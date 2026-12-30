package main

import (
	"context"
	"errors"

	"go.mau.fi/mautrix-whatsapp/pkg/connector"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"
	"messages/adapter/runner"
)

func main() { runner.Main(&connector.WhatsAppConnector{}, nil, link, observeLogin, recoverMedia) }

// Only a private foreground terminal may show a rotating credential. Never
// write QR data to stdout, stderr, files, bridge logs or the gateway.
func link(ctx context.Context, br *b.Bridge, owner id.UserID) error {
	wa := br.Network.(*connector.WhatsAppConnector)
	devices, err := wa.DeviceStore.GetAllDevices(ctx)
	if err != nil {
		return err
	}
	if len(devices) > 0 {
		return errors.New("account already exists")
	}
	return runner.LinkQR(ctx, br, owner, connector.LoginFlowIDQR, nil)
}
