package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// What is recorded leaves in parts of 8 MB for Grafito, which stores them. Only the part being
// filled and the first one (rewritten at the end, with the header) stay in memory; those Grafito
// has not taken yet, because it is restarting, wait on disk.

const partSize = 8 << 20

// Parts waiting for Grafito; past this the recording ends with what it has.
const maxWaiting = 64

type app struct {
	base   string
	secret string
	client *http.Client
}

// refused is an answer that asking again will not change.
type refused struct{ status int }

func (r refused) Error() string { return fmt.Sprintf("grafito answered %d", r.status) }

func (a *app) send(method, path string, body []byte, kind string, into any) error {
	request, err := http.NewRequest(method, a.base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("authorization", "Bearer "+a.secret)
	request.Header.Set("content-type", kind)
	response, err := a.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(response.Body, 1<<16))
	if response.StatusCode >= 400 && response.StatusCode < 500 && response.StatusCode != 429 {
		return refused{response.StatusCode}
	}
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("grafito answered %d", response.StatusCode)
	}
	if err != nil || into == nil {
		return err
	}
	return json.Unmarshal(answer, into)
}

// insist tries again, waiting longer each time, for up to `limit`.
func insist(limit time.Duration, try func() error) error {
	wait, end := time.Second, time.Now().Add(limit)
	for {
		err := try()
		if err == nil {
			return nil
		}
		if _, no := err.(refused); no || time.Now().After(end) {
			return err
		}
		time.Sleep(wait)
		wait = min(wait*2, 15*time.Second)
	}
}

type uploader struct {
	app    *app
	dir    string
	first  []byte
	buffer []byte
	count  int
	queue  chan int
	done   chan struct{}
	mu     sync.Mutex
	err    error
}

func newUploader(a *app, dir string) (*uploader, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	u := &uploader{app: a, dir: dir, buffer: make([]byte, 0, partSize),
		queue: make(chan int, maxWaiting), done: make(chan struct{})}
	go u.run()
	return u, nil
}

func (u *uploader) file(part int) string { return filepath.Join(u.dir, fmt.Sprint(part)) }

func (u *uploader) failed() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.err
}

func (u *uploader) fail(err error) {
	u.mu.Lock()
	if u.err == nil {
		u.err = err
	}
	u.mu.Unlock()
}

func (u *uploader) run() {
	defer close(u.done)
	for part := range u.queue {
		if u.failed() == nil {
			data, err := os.ReadFile(u.file(part))
			if err == nil {
				err = insist(10*time.Minute, func() error { return u.put(part, data) })
			}
			if err != nil {
				u.fail(err)
			}
		}
		_ = os.Remove(u.file(part))
	}
}

func (u *uploader) put(part int, data []byte) error {
	return u.app.send(http.MethodPut, fmt.Sprintf("/parts?n=%d", part), data, "application/octet-stream", nil)
}

func (u *uploader) Write(b []byte) (int, error) {
	if err := u.failed(); err != nil {
		return 0, err
	}
	for rest := b; len(rest) > 0; {
		n := min(partSize-len(u.buffer), len(rest))
		u.buffer = append(u.buffer, rest[:n]...)
		rest = rest[n:]
		if len(u.buffer) == partSize {
			if err := u.cut(); err != nil {
				return 0, err
			}
		}
	}
	return len(b), nil
}

func (u *uploader) cut() error {
	u.count++
	if u.count == 1 {
		u.first = append([]byte(nil), u.buffer...)
	}
	if err := os.WriteFile(u.file(u.count), u.buffer, 0o600); err != nil {
		return err
	}
	u.buffer = u.buffer[:0]
	select {
	case u.queue <- u.count:
		return nil
	default:
		return fmt.Errorf("grafito is not taking the parts")
	}
}

// finish sends what is left and the first part again, now with the finished header.
func (u *uploader) finish(header []byte) (int, error) {
	if len(u.buffer) > 0 || u.count == 0 {
		if u.count == 0 && header != nil {
			copy(u.buffer, header)
			header = nil
		}
		if err := u.cut(); err != nil {
			u.fail(err)
		}
	}
	close(u.queue)
	<-u.done
	_ = os.RemoveAll(u.dir)
	if err := u.failed(); err != nil {
		return u.count, err
	}
	if header != nil {
		copy(u.first, header)
		return u.count, insist(10*time.Minute, func() error { return u.put(1, u.first) })
	}
	return u.count, nil
}
