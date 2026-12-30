package adapter

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	b "maunium.net/go/mautrix/bridgev2"
	n "maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

func (s *Store) GenerateContentURI(_ context.Context, media n.MediaID) (id.ContentURIString, error) {
	if len(media) == 0 {
		return "", id.ErrInvalidContentURI
	}
	return id.ContentURIString("mxc://" + s.server + "/direct_" + base64.RawURLEncoding.EncodeToString(media)), nil
}
func (s *Store) ParseContentURI(_ context.Context, uri id.ContentURIString) (n.MediaID, error) {
	u, err := uri.Parse()
	if err != nil || u.Homeserver != s.server || !strings.HasPrefix(u.FileID, "direct_") {
		return nil, id.ErrInvalidContentURI
	}
	return base64.RawURLEncoding.DecodeString(strings.TrimPrefix(u.FileID, "direct_"))
}

// PutMedia preserves the original MXC reference on import. A hashed filename
// keeps external identifiers out of paths. Publish complete files only.
func (s *Store) PutMedia(uri, contentType string, r io.Reader) error {
	u, err := id.ParseContentURI(uri)
	if err != nil || u.Homeserver != s.server || u.FileID == "" {
		return id.ErrInvalidContentURI
	}
	dir := filepath.Join(s.dir, "media")
	f, err := os.CreateTemp(dir, ".upload-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	size, err := io.Copy(f, r)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	path := filepath.Join(dir, hash(uri))
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	mt, _, err := mime.ParseMediaType(contentType)
	if err != nil || !strings.Contains(mt, "/") {
		mt = "application/octet-stream"
	}
	_, err = s.DB.Exec("INSERT OR REPLACE INTO media(uri,mime,size) VALUES(?,?,?)", uri, mt, size)
	return err
}

func (s *Store) openMedia(ctx context.Context, uri string) (*os.File, string, error) {
	var mt string
	if err := s.DB.QueryRowContext(ctx, "SELECT mime FROM media WHERE uri=?", uri).Scan(&mt); err != nil {
		return nil, "", err
	}
	f, err := os.Open(filepath.Join(s.dir, "media", hash(uri)))
	return f, mt, err
}
func (i *intent) DownloadMedia(ctx context.Context, uri id.ContentURIString, file *event.EncryptedFileInfo) ([]byte, error) {
	if file != nil {
		uri = file.URL
	}
	f, _, err := i.openMedia(ctx, string(uri))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err == nil && file != nil {
		return file.DecryptInPlaceReturn(data)
	}
	return data, err
}
func (i *intent) DownloadMediaToFile(ctx context.Context, uri id.ContentURIString, file *event.EncryptedFileInfo, writable bool, cb func(*os.File) error) error {
	var source io.Reader
	if file == nil {
		f, mt, err := i.openMedia(ctx, string(uri))
		if err != nil {
			return err
		}
		defer f.Close()
		// mautrix-telegram truncates JPEG/PNG input during sticker conversion
		// even when it requests a read-only handle. Keep originals immutable.
		if !writable && !(i.TelegramSelf != "" && (mt == "image/jpeg" || mt == "image/png")) {
			return cb(f)
		}
		source = f
	} else {
		data, err := i.DownloadMedia(ctx, uri, file)
		if err != nil {
			return err
		}
		source = bytes.NewReader(data)
	}
	f, err := os.CreateTemp("", "attachment-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err = io.Copy(f, source); err != nil {
		return err
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return cb(f)
}

func (s *Store) upload(r io.Reader, mt string) (id.ContentURIString, *event.EncryptedFileInfo, error) {
	uri := "mxc://" + s.server + "/" + rand.Text()
	if err := s.PutMedia(uri, mt, r); err != nil {
		return "", nil, err
	}
	return id.ContentURIString(uri), nil, nil
}
func (i *intent) UploadMedia(_ context.Context, _ id.RoomID, data []byte, _, mt string) (id.ContentURIString, *event.EncryptedFileInfo, error) {
	return i.upload(bytes.NewReader(data), mt)
}
func (i *intent) UploadMediaStream(ctx context.Context, _ id.RoomID, _ int64, requireFile bool, cb b.FileStreamCallback) (id.ContentURIString, *event.EncryptedFileInfo, error) {
	f, err := os.CreateTemp("", "attachment-*")
	if err != nil {
		return "", nil, err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	result, err := cb(f)
	if err != nil {
		return "", nil, b.CallbackError{Type: "write", Wrapped: err}
	}
	if result == nil {
		return "", nil, errors.New("missing media result")
	}
	if result.ReplacementFile != "" {
		if !requireFile {
			return "", nil, errors.New("unexpected media replacement")
		}
		f, err = os.Open(result.ReplacementFile)
		if err != nil {
			return "", nil, err
		}
		defer os.Remove(f.Name())
		defer f.Close()
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return "", nil, err
	}
	if err = ctx.Err(); err != nil {
		return "", nil, err
	}
	return i.upload(f, result.MimeType)
}

func (s *Store) registerMedia(mux *http.ServeMux) {
	mux.HandleFunc("GET /media/{host}/{id}", func(w http.ResponseWriter, r *http.Request) {
		uri := "mxc://" + r.PathValue("host") + "/" + r.PathValue("id")
		f, mt, err := s.openMedia(r.Context(), uri)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", mt)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		w.Header().Set("Cache-Control", "private, no-store")
		http.ServeContent(w, r, "", info.ModTime(), f)
	})
	mux.HandleFunc("POST /upload", func(w http.ResponseWriter, r *http.Request) {
		const limit = 16 << 20
		if r.ContentLength == 0 || r.ContentLength > limit {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			return
		}
		uri, _, err := s.upload(http.MaxBytesReader(w, r.Body, limit), r.Header.Get("Content-Type"))
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			return
		}
		respond(w, object{"content_uri": uri}, err)
	})
}

// ReadMedia verifies or streams an existing local blob without loading it all into memory.
func (s *Store) ReadMedia(ctx context.Context, uri id.ContentURIString, consume func(io.Reader) error) error {
	f, _, err := s.openMedia(ctx, string(uri))
	if err != nil {
		return err
	}
	defer f.Close()
	return consume(f)
}
