package main

import (
	"bytes"
	"encoding/binary"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// element reads an element at `at`: its id, its data and where the next one is.
func read(t *testing.T, b []byte, at int) (uint32, []byte, int) {
	t.Helper()
	idSize := 1
	for mask := byte(0x80); b[at]&mask == 0; mask >>= 1 {
		idSize++
	}
	id := uint32(0)
	for _, c := range b[at : at+idSize] {
		id = id<<8 | uint32(c)
	}
	at += idSize
	size, length := 1, 0
	for mask := byte(0x80); b[at]&mask == 0; mask >>= 1 {
		size++
	}
	length = int(b[at]) & (0xFF >> size)
	for _, c := range b[at+1 : at+size] {
		length = length<<8 | int(c)
	}
	at += size
	return id, b[at : at+length], at + length
}

func TestWebm(t *testing.T) {
	var out bytes.Buffer
	file, err := newWebm(&out, 640, 360)
	if err != nil {
		t.Fatal(err)
	}
	for at := int64(0); at < 12000; at += 20 {
		if at%40 == 0 {
			if err := file.add(videoTrack, at, at%2400 == 0, []byte{1, 2, 3}); err != nil {
				t.Fatal(err)
			}
		}
		if err := file.add(audioTrack, at, true, []byte{9}); err != nil {
			t.Fatal(err)
		}
	}
	started := append([]byte(nil), out.Bytes()...)
	header, err := file.finish()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(started[:len(file.header)], file.header) || len(header) != len(file.header) {
		t.Fatal("the header changes of size")
	}
	whole := append(header, out.Bytes()[len(header):]...)
	_, _, at := read(t, whole, 0)
	id, segment, end := read(t, whole, at)
	if id != 0x18538067 || end != len(whole) {
		t.Fatalf("segment %x ends at %d of %d", id, end, len(whole))
	}
	clusters, cues := map[int]bool{}, 0
	for at := 0; at < len(segment); {
		id, data, next := read(t, segment, at)
		switch id {
		case 0x1F43B675:
			clusters[at] = true
		case 0x1549A966:
			value := math.Float64frombits(binary.BigEndian.Uint64(data[len(data)-8:]))
			if value != 11980 {
				t.Fatalf("lasts %v", value)
			}
		case 0x1C53BB6B:
			for point := 0; point < len(data); {
				_, body, after := read(t, data, point)
				_, _, positions := read(t, body, 0)
				_, track, _ := read(t, body, positions)
				_, _, where := read(t, track, 0)
				_, pos, _ := read(t, track, where)
				place := 0
				for _, c := range pos {
					place = place<<8 | int(c)
				}
				if !clusters[place] {
					t.Fatalf("a cue points at %d, where no cluster begins", place)
				}
				cues++
				point = after
			}
		}
		at = next
	}
	if len(clusters) != 5 || cues != 5 {
		t.Fatalf("%d clusters, %d cues", len(clusters), cues)
	}
}

func TestTimeNeverGoesBack(t *testing.T) {
	file, _ := newWebm(&bytes.Buffer{}, 1, 1)
	_ = file.add(videoTrack, 100, true, nil)
	_ = file.add(videoTrack, 90, false, nil)
	if file.last[videoTrack] != 101 {
		t.Fatal(file.last)
	}
}

func TestSoften(t *testing.T) {
	before := int16(math.MinInt16)
	for sample := int32(-200000); sample <= 200000; sample += 500 {
		now := soften(sample)
		if now < before {
			t.Fatalf("%d: %d after %d", sample, now, before)
		}
		before = now
	}
	if soften(1000) != 1000 || soften(-24000) != -24000 {
		t.Fatal("what is not loud changes")
	}
}

func TestMixer(t *testing.T) {
	mix, err := newMixer()
	if err != nil {
		t.Fatal(err)
	}
	v, _ := newVoice()
	mix.join("a", v)
	loud, _ := newMixer()
	for i := range loud.pcm {
		loud.pcm[i] = int16(8000 * math.Sin(float64(i)/10))
	}
	for seq := uint16(65530); seq != 10; seq++ {
		n, _ := loud.encoder.Encode(loud.pcm[:], loud.packet[:])
		if seq == 3 {
			continue // Lost: made up.
		}
		v.push(seq, loud.packet[:n])
		v.push(seq-4, loud.packet[:n]) // Late: not heard twice.
	}
	if len(v.pcm) == 0 || len(v.pcm) > most {
		t.Fatal(len(v.pcm))
	}
	if packet, err := mix.next(); err != nil || len(packet) < 20 {
		t.Fatal(len(packet), err)
	}
	mix.leave("a", v)
	for range 20 {
		if _, err := mix.next(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestUploader(t *testing.T) {
	var mu sync.Mutex
	parts := map[string][]byte{}
	failures := 1
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := new(bytes.Buffer)
		_, _ = body.ReadFrom(r.Body)
		mu.Lock()
		defer mu.Unlock()
		if failures > 0 { // Grafito is starting again.
			failures--
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		parts[r.URL.Query().Get("n")] = body.Bytes()
	}))
	defer server.Close()
	dir := filepath.Join(t.TempDir(), "one")
	up, err := newUploader(&app{base: server.URL, secret: "s", client: server.Client()}, dir)
	if err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("abcdefgh"), partSize/8+100)
	if _, err := up.Write(data); err != nil {
		t.Fatal(err)
	}
	count, err := up.finish([]byte("HEADER"))
	if err != nil || count != 2 {
		t.Fatal(count, err)
	}
	want := append([]byte("HEADER"), data[6:]...)
	if !bytes.Equal(append(parts["1"], parts["2"]...), want) {
		t.Fatal("what arrived is not what was written")
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("the waiting parts are still there")
	}
}

func TestInsistStopsWhenRefused(t *testing.T) {
	times := 0
	err := insist(time.Minute, func() error { times++; return refused{403} })
	if err == nil || times != 1 {
		t.Fatal(times, err)
	}
}
