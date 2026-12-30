package runner

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/skip2/go-qrcode"
	"golang.org/x/sys/unix"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"
)

type PasswordStep func(context.Context, *os.File, b.LoginProcess, *b.LoginStep) (*b.LoginStep, error)

// LinkQR displays rotating credentials on the foreground terminal only.
// A populated database must never enter a new login flow.
func LinkQR(ctx context.Context, br *b.Bridge, owner id.UserID, flowID string, password PasswordStep) error {
	users, err := br.DB.UserLogin.GetAllUserIDsWithLogins(ctx)
	if err != nil {
		return err
	}
	if len(users) > 0 {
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
	process, err := br.Network.CreateLogin(ctx, user, flowID)
	if err != nil {
		return err
	}
	flow, ok := process.(b.LoginProcessDisplayAndWait)
	if !ok {
		return errors.New("unsupported QR flow")
	}
	step, err := flow.Start(ctx)
	if err != nil {
		return err
	}
	fmt.Fprint(tty, "\x1b[?1049h\x1b[?25l")
	defer fmt.Fprint(tty, "\x1b[0m\x1b[2J\x1b[?25h\x1b[?1049l")
	for step != nil && step.Type != b.LoginStepTypeComplete {
		if step.Type == b.LoginStepTypeUserInput && password != nil {
			step, err = password(ctx, tty, process, step)
			if err != nil {
				flow.Cancel()
				return err
			}
			continue
		}
		if step.Type != b.LoginStepTypeDisplayAndWait {
			break
		}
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
