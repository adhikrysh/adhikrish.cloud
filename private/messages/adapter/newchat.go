package adapter

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"regexp"
	"sync"
	"time"

	b "maunium.net/go/mautrix/bridgev2"
)

// Both pinned connectors return a DM key on resolution. Hold that exact key
// briefly so confirming a preview never resolves a reassigned handle again.
type recipient struct {
	login *b.UserLogin
	chat  *b.CreateChatResponse
	until time.Time
}

var international = regexp.MustCompile(`^\+[1-9][0-9]{5,14}$`)
var telegramHandle = regexp.MustCompile(`^@[a-zA-Z][a-zA-Z0-9_]{3,30}[a-zA-Z0-9]$`)

func (s *Store) registerNewChat(mux *http.ServeMux) {
	var mu sync.Mutex
	pending := map[string]recipient{}
	handler := func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var input struct{ Identifier, Token string }
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&input) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		owner, err := s.br.GetUserByMXID(ctx, s.Owner)
		if err != nil {
			respond(w, nil, err)
			return
		}
		logins := owner.GetUserLogins()
		if len(logins) != 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		login := logins[0]
		api, ok := login.Client.(b.IdentifierResolvingNetworkAPI)
		if !ok || !api.IsLoggedIn() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		mu.Lock()
		for key, value := range pending {
			if time.Now().After(value.until) {
				delete(pending, key)
			}
		}
		preview := pending[input.Token]
		mu.Unlock()
		if r.URL.Path == "/resolve" {
			if !international.MatchString(input.Identifier) && !(s.br.Network.GetName().NetworkID == "telegram" && telegramHandle.MatchString(input.Identifier)) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			result, err := api.ResolveIdentifier(ctx, input.Identifier, true)
			if err != nil || result == nil || result.UserID == "" || result.Chat == nil || result.Chat.PortalKey.IsEmpty() {
				respond(w, object{"unresolved": true}, nil)
				return
			}
			name := input.Identifier
			if result.UserInfo != nil && result.UserInfo.Name != nil && *result.UserInfo.Name != "" {
				name = *result.UserInfo.Name
			}
			token := rand.Text()
			mu.Lock()
			pending[token] = recipient{login, result.Chat, time.Now().Add(2 * time.Minute)}
			mu.Unlock()
			respond(w, object{"name": name, "token": token}, nil)
			return
		}
		if preview.login != login {
			respond(w, object{"expired": true}, nil)
			return
		}
		// Avoid provisioning's orphan cleanup. Reuse existing portals as-is.
		portal, err := s.br.GetPortalByKey(ctx, preview.chat.PortalKey)
		if err == nil {
			err = portal.CreateMatrixRoom(ctx, login, preview.chat.PortalInfo)
		}
		if err != nil {
			respond(w, nil, err)
			return
		}
		respond(w, object{"room": portal.MXID}, nil)
	}
	mux.HandleFunc("POST /resolve", handler)
	mux.HandleFunc("POST /start", handler)
}
