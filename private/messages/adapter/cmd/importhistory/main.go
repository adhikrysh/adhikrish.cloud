// importhistory only accepts offline SQLite snapshots. Run without networking.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"github.com/mattn/go-sqlite3"
	"messages/adapter/migration"
	"os"
	"os/signal"
)

func main() {
	var cfg migration.Config
	flag.StringVar(&cfg.Synapse, "synapse", "", "snapshot directory containing homeserver.db and media_store")
	flag.StringVar(&cfg.Bridge, "bridge", "", "WhatsApp bridge.db snapshot")
	flag.StringVar(&cfg.Out, "out", "", "new private directory, must not exist")
	flag.StringVar(&cfg.Server, "server", "", "existing server name")
	flag.StringVar(&cfg.Bot, "bot", "", "existing bot user ID")
	flag.StringVar(&cfg.Owner, "owner", "", "existing owner user ID")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	report, err := migration.Run(ctx, cfg)
	json.NewEncoder(os.Stdout).Encode(report)
	if err != nil {
		// SQLite and protocol errors may contain private identifiers.
		fmt.Fprintln(os.Stderr, "import failed during", report.Step, "(no cutover). Check snapshot consistency, schema, server and account.")
		var sqlerr sqlite3.Error
		if errors.As(err, &sqlerr) {
			fmt.Fprintln(os.Stderr, "SQLite code", int(sqlerr.ExtendedCode))
		}
		os.Exit(1)
	}
}
