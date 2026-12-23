package main

import (
	"encoding/binary"
	"io"
	"math"
)

// A WebM file written as it is recorded: VP8 as it arrives and one Opus track. Every cluster says
// its own size, so what was written before a crash still plays. The length, and where each cluster
// is, are only known at the end: their room is kept in the header and filled in then.

const (
	videoTrack = 1
	audioTrack = 2
	// Clusters are cut at a key frame past the first, and anyway at the second.
	clusterMin = 2000
	clusterMax = 5000
	// Room for the index of sections (SeekHead).
	seekRoom = 80
	// Opus: samples at 48 kHz the decoder throws away at the start.
	preSkip = 312
)

type cue struct {
	at  int64
	pos int64
}

type webm struct {
	out     io.Writer
	written int64
	header  []byte
	// Where things are inside the header.
	segment, seek, info, duration, tracks int64

	cluster []byte
	start   int64
	open    bool
	key     bool
	cues    []cue
	last    [3]int64
	end     int64
}

func vint(size int64) []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, uint64(size)|1<<56)
	return b
}

func element(id uint32, data []byte) []byte {
	return append(append(idBytes(id), vint(int64(len(data)))...), data...)
}

func idBytes(id uint32) []byte {
	b := make([]byte, 4)
	binary.BigEndian.PutUint32(b, id)
	for len(b) > 1 && b[0] == 0 {
		b = b[1:]
	}
	return b
}

func number(id uint32, value uint64) []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, value)
	for len(b) > 1 && b[0] == 0 {
		b = b[1:]
	}
	return element(id, b)
}

func float(id uint32, value float64) []byte {
	b := make([]byte, 8)
	binary.BigEndian.PutUint64(b, math.Float64bits(value))
	return element(id, b)
}

func text(id uint32, value string) []byte { return element(id, []byte(value)) }

func join(parts ...[]byte) []byte {
	var all []byte
	for _, part := range parts {
		all = append(all, part...)
	}
	return all
}

// void fills `size` bytes (at least 9) that a reader skips.
func void(size int) []byte {
	return append(append([]byte{0xEC}, vint(int64(size-9))...), make([]byte, size-9)...)
}

func newWebm(out io.Writer, width, height int) (*webm, error) {
	w := &webm{out: out, last: [3]int64{-1, -1, -1}}
	opus := []byte("OpusHead")
	opus = append(opus, 1, 1)
	opus = binary.LittleEndian.AppendUint16(opus, preSkip)
	opus = binary.LittleEndian.AppendUint32(opus, sampleRate)
	opus = append(opus, 0, 0, 0)

	h := element(0x1A45DFA3, join(
		number(0x4286, 1), number(0x42F7, 1), number(0x42F2, 4), number(0x42F3, 8),
		text(0x4282, "webm"), number(0x4287, 4), number(0x4285, 2)))
	h = append(h, idBytes(0x18538067)...)
	h = append(h, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF)
	w.segment = int64(len(h))
	w.seek = int64(len(h))
	h = append(h, void(seekRoom)...)
	w.info = int64(len(h))
	scale := join(number(0x2AD7B1, 1_000_000), text(0x4D80, "Grafito"), text(0x5741, "Grafito"))
	// The length goes last: an element of 2 bytes of id, 8 of size and 8 of value.
	info := element(0x1549A966, append(scale, void(18)...))
	w.duration = w.info + int64(len(info)) - 18
	h = append(h, info...)
	w.tracks = int64(len(h))
	h = append(h, element(0x1654AE6B, join(
		element(0xAE, join(number(0xD7, videoTrack), number(0x73C5, videoTrack), number(0x83, 1),
			number(0x9C, 0), text(0x86, "V_VP8"),
			element(0xE0, join(number(0xB0, uint64(width)), number(0xBA, uint64(height)))))),
		element(0xAE, join(number(0xD7, audioTrack), number(0x73C5, audioTrack), number(0x83, 2),
			number(0x9C, 0), text(0x86, "A_OPUS"), element(0x63A2, opus),
			number(0x56AA, preSkip*1_000_000_000/sampleRate), number(0x56BB, 80_000_000),
			element(0xE1, join(float(0xB5, sampleRate), number(0x9F, 1))))),
	))...)
	w.header = h
	return w, w.write(h)
}

func (w *webm) write(b []byte) error {
	n, err := w.out.Write(b)
	w.written += int64(n)
	return err
}

// add puts a frame in, at `at` milliseconds from the start. Within a track time never goes back.
func (w *webm) add(track int, at int64, key bool, data []byte) error {
	if at <= w.last[track] {
		at = w.last[track] + 1
	}
	w.last[track] = at
	w.end = max(w.end, at)
	age := at - w.start
	if w.open && ((track == videoTrack && key && age >= clusterMin) || age >= clusterMax) {
		if err := w.flush(); err != nil {
			return err
		}
	}
	if !w.open {
		w.open, w.start, w.key = true, at, track == videoTrack && key
		w.cluster = append(w.cluster[:0], number(0xE7, uint64(at))...)
	}
	flags := byte(0)
	if key {
		flags = 0x80
	}
	block := make([]byte, 0, len(data)+4)
	block = append(block, 0x80|byte(track))
	block = binary.BigEndian.AppendUint16(block, uint16(int16(at-w.start)))
	block = append(append(block, flags), data...)
	w.cluster = append(w.cluster, element(0xA3, block)...)
	return nil
}

func (w *webm) flush() error {
	if !w.open {
		return nil
	}
	w.open = false
	if w.key {
		w.cues = append(w.cues, cue{w.start, w.written - w.segment})
	}
	return w.write(element(0x1F43B675, w.cluster))
}

// size is what the file would take if it ended now, but for a little.
func (w *webm) size() int64 { return w.written + int64(len(w.cluster)) + int64(len(w.cues))*60 }

// finish writes what is left and gives back the header as it should have been.
func (w *webm) finish() ([]byte, error) {
	if err := w.flush(); err != nil {
		return nil, err
	}
	cuesAt := w.written - w.segment
	var points []byte
	for _, c := range w.cues {
		points = append(points, element(0xBB, join(number(0xB3, uint64(c.at)),
			element(0xB7, join(number(0xF7, videoTrack), number(0xF1, uint64(c.pos))))))...)
	}
	seeks := join(seekTo(0x1549A966, w.info-w.segment), seekTo(0x1654AE6B, w.tracks-w.segment))
	if len(w.cues) > 0 {
		if err := w.write(element(0x1C53BB6B, points)); err != nil {
			return nil, err
		}
		seeks = append(seeks, seekTo(0x1C53BB6B, cuesAt)...)
	}
	h := append([]byte(nil), w.header...)
	copy(h[w.segment-8:], vint(w.written-w.segment))
	index := element(0x114D9B74, seeks)
	copy(h[w.seek:], append(index, void(seekRoom-len(index))...))
	copy(h[w.duration:], float(0x4489, float64(w.end)))
	return h, nil
}

// seekTo takes always the same bytes, whatever the place.
func seekTo(id uint32, pos int64) []byte {
	at := make([]byte, 5)
	for i := range at {
		at[i] = byte(pos >> (8 * (4 - i)))
	}
	seekID := append([]byte{0x53, 0xAB, 0x84}, idBytes(id)...)
	seekPos := append([]byte{0x53, 0xAC, 0x85}, at...)
	body := append(seekID, seekPos...)
	return append([]byte{0x4D, 0xBB, 0x80 | byte(len(body))}, body...)
}
