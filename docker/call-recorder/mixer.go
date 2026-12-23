package main

import (
	"math"
	"sync"

	"gopkg.in/hraban/opus.v2"
)

// The voices of a call in one track. Each one is decoded as it arrives and waits a moment, so a
// late packet is still in time; every 20 ms a piece of each is added up and encoded once.

const (
	sampleRate = 48000
	frame      = sampleRate / 50
	// What a voice waits before it is heard, and the most it may pile up.
	settle = 3 * frame
	most   = 15 * frame
	// The longest packet of Opus, 120 ms.
	longest = 6 * frame
	maxLost = 5
)

type voice struct {
	mu      sync.Mutex
	decoder *opus.Decoder
	pcm     []int16
	playing bool
	seq     uint16
	heard   bool
	scratch [longest]int16
}

func newVoice() (*voice, error) {
	decoder, err := opus.NewDecoder(sampleRate, 1)
	return &voice{decoder: decoder}, err
}

// push decodes a packet. What was lost just before it is made up from what surrounds it.
func (v *voice) push(seq uint16, payload []byte) {
	if len(payload) == 0 {
		return
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	gap := seq - v.seq - 1
	if v.heard && gap > 0x7FFF {
		return // Older than what was already played.
	}
	if v.heard && gap > 0 && gap <= maxLost {
		for range gap {
			lost := v.scratch[:frame]
			if v.decoder.DecodePLC(lost) == nil {
				v.pcm = append(v.pcm, lost...)
			}
		}
	}
	v.seq, v.heard = seq, true
	n, err := v.decoder.Decode(payload, v.scratch[:])
	if err != nil {
		return
	}
	v.pcm = append(v.pcm, v.scratch[:n]...)
	if len(v.pcm) > most {
		v.pcm = append(v.pcm[:0], v.pcm[len(v.pcm)-settle:]...)
	}
}

// take adds the next piece to `sum`.
func (v *voice) take(sum []int32) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	if !v.playing {
		if len(v.pcm) < settle {
			return false
		}
		v.playing = true
	}
	if len(v.pcm) < frame {
		v.playing = false
		return false
	}
	for i, sample := range v.pcm[:frame] {
		sum[i] += int32(sample)
	}
	v.pcm = append(v.pcm[:0], v.pcm[frame:]...)
	return true
}

type mixer struct {
	mu      sync.Mutex
	voices  map[string]*voice
	encoder *opus.Encoder
	sum     [frame]int32
	pcm     [frame]int16
	packet  [1500]byte
}

func newMixer() (*mixer, error) {
	encoder, err := opus.NewEncoder(sampleRate, 1, opus.AppAudio)
	if err != nil {
		return nil, err
	}
	if err := encoder.SetBitrate(64000); err != nil {
		return nil, err
	}
	// A little less quality than the most: the difference is not heard, and it takes half the time.
	if err := encoder.SetComplexity(5); err != nil {
		return nil, err
	}
	return &mixer{voices: map[string]*voice{}, encoder: encoder}, nil
}

func (m *mixer) join(id string, v *voice) {
	m.mu.Lock()
	m.voices[id] = v
	m.mu.Unlock()
}

func (m *mixer) leave(id string, v *voice) {
	m.mu.Lock()
	if m.voices[id] == v {
		delete(m.voices, id)
	}
	m.mu.Unlock()
}

// next is the following 20 ms of everybody, encoded.
func (m *mixer) next() ([]byte, error) {
	clear(m.sum[:])
	m.mu.Lock()
	for _, v := range m.voices {
		v.take(m.sum[:])
	}
	m.mu.Unlock()
	for i, sample := range m.sum {
		m.pcm[i] = soften(sample)
	}
	n, err := m.encoder.Encode(m.pcm[:], m.packet[:])
	return m.packet[:n], err
}

// soften bends what is too loud instead of cutting it.
func soften(sample int32) int16 {
	const knee = 24000
	loud := sample
	if loud < 0 {
		loud = -loud
	}
	if loud <= knee {
		return int16(sample)
	}
	room := float64(math.MaxInt16 - knee)
	bent := knee + room*math.Tanh(float64(loud-knee)/room)
	if sample < 0 {
		return int16(-bent)
	}
	return int16(bent)
}
