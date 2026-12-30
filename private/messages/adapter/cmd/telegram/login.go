package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"go.mau.fi/mautrix-telegram/pkg/connector"
	"go.mau.fi/mautrix-telegram/pkg/connector/ids"
	"golang.org/x/term"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
	"messages/adapter/runner"
)

func link(ctx context.Context, br *b.Bridge, owner id.UserID) error {
	// A removed login may leave an old account's local history behind.
	var occupied bool
	if err := br.Matrix.(*adapter.Store).DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM conversations)").Scan(&occupied); err != nil {
		return err
	}
	if occupied {
		return errors.New("nonempty Telegram history")
	}
	return runner.LinkQR(ctx, br, owner, connector.LoginFlowIDQR, password)
}

func password(ctx context.Context, tty *os.File, process b.LoginProcess, step *b.LoginStep) (*b.LoginStep, error) {
	input, ok := process.(b.LoginProcessUserInput)
	if !ok || (step.StepID != connector.LoginStepIDPassword && step.StepID != connector.LoginStepIDPasswordIncorrect) {
		return nil, errors.New("unexpected Telegram login step")
	}
	fmt.Fprint(tty, "\x1b[2J\x1b[H")
	if step.StepID == connector.LoginStepIDPasswordIncorrect {
		fmt.Fprintln(tty, "Incorrect password. Try again.")
	}
	fmt.Fprint(tty, "Telegram two-step verification password (hidden): ")
	value, err := term.ReadPassword(int(tty.Fd()))
	defer clear(value)
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return input.SubmitUserInput(ctx, map[string]string{connector.LoginStepIDPassword: string(value)})
}

func observeLogin(_ context.Context, login *b.UserLogin, s *adapter.Store) {
	s.TelegramSelf = s.FormatGhostMXID(ids.UserLoginIDToUserID(login.ID))
	// Telegram uses channel: IDs for both supergroups and broadcasts.
	// Only the latter must stay out of priority on a personal mention.
	s.IsBroadcast = func(ctx context.Context, room id.RoomID) (bool, error) {
		p, err := login.Bridge.DB.Portal.GetByMXID(ctx, room)
		if err != nil || p == nil {
			return true, err
		}
		return strings.HasPrefix(string(p.ID), "channel:") && !p.Metadata.(*connector.PortalMetadata).IsSuperGroup, nil
	}
}
