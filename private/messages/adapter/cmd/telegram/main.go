package main

import (
	"go.mau.fi/mautrix-telegram/pkg/connector"
	"messages/adapter/runner"
)

func main() {
	c := &connector.TelegramConnector{}
	runner.Main(c, func() {
		// Same device defaults as the pinned Telegram executable.
		d := &c.Config.DeviceInfo
		if d.AppVersion == "auto" {
			d.AppVersion = "26.12"
		}
		if d.SystemVersion == "auto" {
			d.SystemVersion = ""
		}
		if d.DeviceModel == "auto" || d.DeviceModel == "" {
			d.DeviceModel = "mautrix-telegram"
		}
	}, link, observeLogin, nil)
}
