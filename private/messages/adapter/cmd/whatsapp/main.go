package main

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/skip2/go-qrcode"
	"go.mau.fi/mautrix-whatsapp/pkg/connector"
	"golang.org/x/sys/unix"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"
	"messages/adapter/runner"
)

func main() { runner.Main(&connector.WhatsAppConnector{}, nil, link, observeLogin, recoverMedia) }

// Only a private foreground terminal may show a rotating credential. Never
// write QR data to stdout, stderr, files, bridge logs or the gateway.
func link(ctx context.Context, br *b.Bridge, owner id.UserID) error {
	wa := br.Network.(*connector.WhatsAppConnector)
	users, err := br.DB.UserLogin.GetAllUserIDsWithLogins(ctx)
	if err != nil {
		return err
	}
	devices, err := wa.DeviceStore.GetAllDevices(ctx)
	if err != nil {
		return err
	}
	if len(users) > 0 || len(devices) > 0 {
		return errors.New("account already exists")
	}
	tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer tty.Close()
	user, err := br.GetUserByMXID(ctx, owner)
	if err != nil {
		return err
	}
	process, err := wa.CreateLogin(ctx, user, connector.LoginFlowIDQR)
	if err != nil {
		return err
	}
	flow := process.(b.LoginProcessDisplayAndWait)
	step, err := flow.Start(ctx)
	if err != nil {
		return err
	}
	fmt.Fprint(tty, "\x1b[?1049h\x1b[?25l")
	defer fmt.Fprint(tty, "\x1b[0m\x1b[2J\x1b[?25h\x1b[?1049l")
	for step != nil && step.Type == b.LoginStepTypeDisplayAndWait {
		params := step.DisplayAndWaitParams
		if params == nil || params.Type != b.LoginDisplayTypeQR || params.Data == "" {
			break
		}
		code, err := qrcode.New(params.Data, qrcode.Medium)
		if err != nil {
			flow.Cancel()
			return err
		}
		size, err := unix.IoctlGetWinsize(int(tty.Fd()), unix.TIOCGWINSZ)
		width := len(code.Bitmap())
		if err != nil || int(size.Col) <= width || int(size.Row) < (width+1)/2+2 {
			flow.Cancel()
			fmt.Fprintln(os.Stderr, "enlarge the terminal before linking")
			return errors.New("insufficient terminal size")
		}
		if _, err = fmt.Fprint(tty, "\x1b[2J\x1b[H\x1b[30;107m", code.ToSmallString(true), "\x1b[0m"); err != nil {
			flow.Cancel()
			return err
		}
		step, err = flow.Wait(ctx)
		if err != nil {
			return err
		}
	}
	if step == nil || step.Type != b.LoginStepTypeComplete {
		flow.Cancel()
		return errors.New("unsupported login step")
	}
	return nil
}
