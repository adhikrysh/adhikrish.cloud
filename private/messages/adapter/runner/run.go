// Package runner connects one upstream network directly to a local store.
package runner

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/rs/zerolog"
	"go.mau.fi/util/dbutil"
	_ "go.mau.fi/util/dbutil/litestream"
	"golang.org/x/sys/unix"
	"gopkg.in/yaml.v3"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/bridgeconfig"
	"maunium.net/go/mautrix/bridgev2/commands"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
)

// Open constructs the bridge without starting connectors or connecting logins.
// Use the original bridge config and a separate database for each network.
func Open(configPath, dataDir, owner string, network bridgev2.NetworkConnector) (*bridgev2.Bridge, *adapter.Store, error) {
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return nil, nil, err
	}
	var cfg bridgeconfig.Config
	if yaml.Unmarshal(raw, &cfg) != nil {
		return nil, nil, errors.New("invalid bridge config")
	}
	_, data, _ := network.GetConfig()
	if cfg.Network.Decode(data) != nil {
		return nil, nil, errors.New("invalid network config")
	}
	if validator, ok := network.(bridgev2.ConfigValidatingNetwork); ok {
		if err := validator.ValidateConfig(); err != nil {
			return nil, nil, err
		}
	}
	if cfg.Encryption.Require || cfg.Encryption.Default || cfg.DirectMedia.Enabled {
		return nil, nil, errors.New("requires local media storage and unencrypted Matrix rooms")
	}
	if cfg.EnvConfigPrefix != "" {
		return nil, nil, errors.New("environment overrides unsupported, use a resolved config")
	}
	if cfg.Database.Type != "sqlite3-fk-wal" || !strings.HasPrefix(cfg.Database.URI, "file:") || !strings.Contains(cfg.Database.URI, "_txlock=immediate") {
		return nil, nil, errors.New("expected sqlite3-fk-wal file URI with _txlock=immediate")
	}
	_, domain, err := id.UserID(owner).ParseAndValidateStrict()
	if err != nil || domain != cfg.Homeserver.Domain || !cfg.Bridge.Permissions.Get(id.UserID(owner)).Admin {
		return nil, nil, errors.New("owner must be a local bridge administrator")
	}
	if cfg.AppService.Bot.Username == "" || cfg.AppService.UsernameTemplate == "" {
		return nil, nil, errors.New("missing appservice bot or username template")
	}
	// QueueMatrixEvent dispatches a prefix match as an admin command before
	// it looks up a chat. No valid JSON text can start with this invalid UTF-8
	// byte, so pasted commands are always ordinary messages.
	cfg.Bridge.CommandPrefix = "\xff"
	cfg.Bridge.Backfill = cfg.Backfill
	cfg.Bridge.Proxy = cfg.Proxy
	// Retain mxmain's owner and empty bridge ID so portal and message lookups
	// use the namespace of the existing database.
	dbOwner := "megabridge/mautrix-" + network.GetName().NetworkID
	log := zerolog.Nop()
	// bridgev2 otherwise sends a read before even attempting a message,
	// edit, reaction or deletion. Only confirmed new messages qualify.
	network.GetCapabilities().ImplicitReadReceipts = false
	if network.GetCapabilities().ImplicitReadReceipts {
		return nil, nil, errors.New("cannot disable implicit reads")
	}
	if network.GetName().NetworkID == "whatsapp" {
		diag, diagErr := newMediaDiagnostics()
		if diagErr != nil {
			return nil, nil, diagErr
		}
		log = zerolog.New(diag).Level(zerolog.DebugLevel)
	}
	db, err := dbutil.NewFromConfig(dbOwner, cfg.Database, dbutil.ZeroLogger(log))
	if err != nil {
		return nil, nil, err
	}
	s, err := adapter.Open(dataDir, domain, "@"+cfg.AppService.Bot.Username+":"+domain)
	if err != nil {
		db.Close()
		return nil, nil, err
	}
	s.Owner = id.UserID(owner)
	s.GhostTemplate = cfg.AppService.UsernameTemplate
	br := bridgev2.NewBridge("", db, log, &cfg.Bridge, s, network, commands.NewProcessor)
	if media, ok := network.(bridgev2.MaxFileSizeingNetwork); ok {
		media.SetMaxFileSize(16 << 20)
	}
	return br, s, nil
}

// Keep the existing bridge namespace private to this owner. Upstream
// Start() would otherwise connect every account present in the database.
func start(ctx context.Context, br *bridgev2.Bridge, s *adapter.Store, observe ObserveLogin) error {
	if err := br.StartConnectors(ctx); err != nil {
		return err
	}
	users, err := br.DB.UserLogin.GetAllUserIDsWithLogins(ctx)
	if err != nil {
		return err
	}
	for _, u := range users {
		if u != s.Owner {
			return errors.New("unexpected account owner in connector database")
		}
	}
	// Attach passive observers before Connect can deliver the offline backlog.
	active, err := br.GetUsersToStart(ctx)
	if err != nil {
		return err
	}
	for _, u := range active {
		if len(u.GetUserLogins()) > 1 {
			return errors.New("multiple account logins in one connector")
		}
		if observe != nil {
			for _, login := range u.GetUserLogins() {
				observe(ctx, login, s)
			}
		}
	}
	if err := s.RecoverTelegramReads(ctx); err != nil {
		return err
	}
	br.StartLoginsForUsers(ctx, active)
	go br.PostStart(ctx)
	return nil
}

type ObserveLogin func(context.Context, *bridgev2.UserLogin, *adapter.Store)
type LinkAccount func(context.Context, *bridgev2.Bridge, id.UserID) error

func Main(network bridgev2.NetworkConnector, afterInit func(), linkAccount LinkAccount, observe ObserveLogin, background func(context.Context, *bridgev2.Bridge, *adapter.Store)) {
	syscall.Umask(0077)
	config := flag.String("config", "config.yaml", "resolved upstream config")
	data := flag.String("data", "/store", "application storage")
	socket := flag.String("socket", "/run/adapter.sock", "gateway socket")
	owner := flag.String("owner", "@owner:messages.invalid", "local owner")
	var link bool
	if linkAccount != nil {
		flag.BoolVar(&link, "link", false, "link an empty account interactively, then exit")
	}
	flag.Parse()
	if link {
		for _, fd := range []*os.File{os.Stdin, os.Stdout} {
			if _, err := unix.IoctlGetWinsize(int(fd.Fd()), unix.TIOCGWINSZ); err != nil {
				fmt.Fprintln(os.Stderr, "link requires a private interactive terminal")
				os.Exit(1)
			}
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	br, s, err := Open(*config, *data, *owner, network)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if afterInit != nil {
		afterInit()
	}
	if link {
		if err = br.StartConnectors(ctx); err == nil {
			err = linkAccount(ctx, br, s.Owner)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "link failed or refused. confirm both the login and device stores are empty")
		}
	} else if err = start(br.Log.WithContext(ctx), br, s, observe); err == nil {
		if background == nil {
			err = s.Serve(ctx, *socket)
		} else {
			done := make(chan struct{})
			go func() { defer close(done); background(ctx, br, s) }()
			err = s.Serve(ctx, *socket)
			stop()
			<-done
		}
	} else {
		fmt.Fprintf(os.Stderr, "connector startup failed (%T)\n", err)
	}
	br.Stop()
	closeErr := s.Close()
	if (err != nil && !errors.Is(err, context.Canceled)) || closeErr != nil {
		fmt.Fprintln(os.Stderr, "connector startup, socket or shutdown failed")
		os.Exit(1)
	}
}
