package main

import (
	_ "embed"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/livekit/server-sdk-go/v2/pkg/samplebuilder"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

// One recording: it enters the call without being seen, takes everybody's sound and the picture of
// one person at a time (the shared screen, or whoever is speaking), and writes them to a file. The
// picture is copied as it arrives, never encoded again, which is what makes it cheap.

const (
	width  = 1280
	height = 720
	// Who speaks has the picture at least this long, so it does not jump with every word.
	holdPicture = 2 * time.Second
	// With nobody left in the call the recording ends by itself.
	emptyFor = 60 * time.Second
	// A key frame every so often is what lets a player jump to the middle.
	keyEvery = 10 * time.Second
	// How long a chosen picture may take to arrive before it is asked for again.
	pictureLate = 4 * time.Second
)

// A black picture for when nobody shows anything.
//
//go:embed black.vp8
var black []byte

type picture struct {
	pub    *lksdk.RemoteTrackPublication
	person *lksdk.RemoteParticipant
	asked  time.Time
	ssrc   webrtc.SSRC
}

type recording struct {
	id     string
	app    *app
	log    *slog.Logger
	room   *lksdk.Room
	mixer  *mixer
	upload *uploader

	// Guards the file and what is in the picture.
	mu        sync.Mutex
	file      *webm
	started   time.Time
	shown     *picture // The one being written.
	next      *picture // The one asked for, until its first key frame.
	changed   time.Time
	speaker   string
	lastBlack time.Time
	lastKey   time.Time

	stopOnce sync.Once
	stopped  chan struct{}
	reason   string
	bytes    atomic.Int64
	finished chan struct{}
}

func record(id string, a *app, dir, url, token string, log *slog.Logger) (*recording, error) {
	mix, err := newMixer()
	if err != nil {
		return nil, err
	}
	upload, err := newUploader(a, dir)
	if err != nil {
		return nil, err
	}
	r := &recording{id: id, app: a, log: log.With("recording", id), mixer: mix, upload: upload,
		stopped: make(chan struct{}), finished: make(chan struct{})}
	callback := lksdk.NewRoomCallback()
	callback.OnDisconnected = func() { r.stop("disconnected") }
	callback.OnActiveSpeakersChanged = r.speakers
	callback.OnTrackSubscribed = r.subscribed
	callback.OnTrackPublished = func(pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) { r.hear(pub) }
	r.room, err = lksdk.ConnectToRoomWithToken(url, token, callback,
		lksdk.WithAutoSubscribe(false), lksdk.WithDisableTURN(), lksdk.WithDisableRegionDiscovery())
	if err != nil {
		upload.fail(err)
		_, _ = upload.finish(nil)
		return nil, err
	}
	r.started = time.Now()
	r.file, err = newWebm(upload, width, height)
	if err != nil {
		r.room.Disconnect()
		return nil, err
	}
	for _, person := range r.room.GetRemoteParticipants() {
		for _, pub := range person.TrackPublications() {
			if remote, ok := pub.(*lksdk.RemoteTrackPublication); ok {
				r.hear(remote)
			}
		}
	}
	go r.run()
	return r, nil
}

func (r *recording) stop(reason string) {
	r.stopOnce.Do(func() {
		r.reason = reason
		close(r.stopped)
	})
}

// hear asks for every sound. The pictures are asked for one at a time, by `choose`.
func (r *recording) hear(pub *lksdk.RemoteTrackPublication) {
	if pub.Kind() == lksdk.TrackKindAudio {
		if err := pub.SetSubscribed(true); err != nil {
			r.log.Warn("could not ask for a sound", "error", err)
		}
	}
}

func (r *recording) speakers(people []lksdk.Participant) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(people) > 0 {
		r.speaker = people[0].Identity()
	}
}

func (r *recording) subscribed(track *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, person *lksdk.RemoteParticipant) {
	if track.Kind() == webrtc.RTPCodecTypeAudio {
		r.listen(track, pub.SID())
		return
	}
	r.mu.Lock()
	if r.next == nil || r.next.pub != pub {
		r.mu.Unlock()
		_ = pub.SetSubscribed(false)
		return
	}
	target := r.next
	target.ssrc = track.SSRC()
	r.mu.Unlock()
	_ = pub.SetVideoQuality(livekit.VideoQuality_HIGH)
	person.WritePLI(track.SSRC())
	r.watch(track, target)
}

func (r *recording) listen(track *webrtc.TrackRemote, id string) {
	v, err := newVoice()
	if err != nil {
		r.log.Error("could not decode a sound", "error", err)
		return
	}
	r.mixer.join(id, v)
	defer r.mixer.leave(id, v)
	for {
		packet, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		v.push(packet.SequenceNumber, packet.Payload)
	}
}

func isKey(frame []byte) bool { return len(frame) >= 10 && frame[0]&1 == 0 }

// watch copies a picture to the file while it is the chosen one.
func (r *recording) watch(track *webrtc.TrackRemote, p *picture) {
	lost := true
	builder := samplebuilder.New(200, &codecs.VP8Packet{}, 90000,
		samplebuilder.WithPacketDroppedHandler(func() { lost = true }))
	var first uint32
	var base time.Duration
	begun := false
	asked := time.Now()
	for {
		packet, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		builder.Push(packet)
		for {
			sample, stamp := builder.PopWithTimestamp()
			if sample == nil {
				break
			}
			key := isKey(sample.Data)
			if lost && !key {
				// What follows a loss would show broken: nothing until the next whole picture.
				if time.Since(asked) > 500*time.Millisecond {
					asked = time.Now()
					p.person.WritePLI(track.SSRC())
				}
				continue
			}
			lost = false
			now := time.Since(r.started)
			at := base + time.Duration(stamp-first)*time.Second/90000
			// The clock of who sends is followed unless it drifts from ours.
			if drift := at - now; !begun || drift > 150*time.Millisecond || drift < -400*time.Millisecond {
				first, base, at, begun = stamp, now, now, true
			}
			if !r.show(p, at.Milliseconds(), key, sample.Data) {
				return
			}
		}
	}
}

// show writes a frame, and makes `p` the picture of the file with its first key frame.
func (r *recording) show(p *picture, at int64, key bool, data []byte) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.next == p && key {
		old := r.shown
		r.shown, r.next, r.changed = p, nil, time.Now()
		if old != nil {
			_ = old.pub.SetSubscribed(false)
		}
	}
	if r.shown != p {
		return r.next == p
	}
	if key {
		r.lastKey = time.Now()
	}
	r.write(videoTrack, at, key, data)
	return true
}

// write is always called with `mu` held.
func (r *recording) write(track int, at int64, key bool, data []byte) {
	if r.file == nil {
		return
	}
	if err := r.file.add(track, at, key, data); err != nil {
		r.log.Error("the recording cannot go on", "error", err)
		go r.stop("upload")
	}
	r.bytes.Store(r.file.size())
}

// visible is what a person shows of a kind, if it is on.
func visible(person *lksdk.RemoteParticipant, source livekit.TrackSource) *lksdk.RemoteTrackPublication {
	pub, ok := person.GetTrackPublication(source).(*lksdk.RemoteTrackPublication)
	if !ok || pub == nil || pub.IsMuted() || pub.MimeType() != webrtc.MimeTypeVP8 {
		return nil
	}
	return pub
}

// best is the picture that should be seen now: a shared screen, whoever speaks, the one there was,
// or anybody's.
func (r *recording) best() (*lksdk.RemoteTrackPublication, *lksdk.RemoteParticipant) {
	var pub, screen *lksdk.RemoteTrackPublication
	var who, sharing *lksdk.RemoteParticipant
	rank := 0
	for _, person := range r.room.GetRemoteParticipants() {
		if s := visible(person, livekit.TrackSource_SCREEN_SHARE); s != nil {
			if screen == nil || (r.shown != nil && r.shown.pub == s) {
				screen, sharing = s, person
			}
		}
		camera := visible(person, livekit.TrackSource_CAMERA)
		if camera == nil {
			continue
		}
		score := 1
		if r.shown != nil && r.shown.pub == camera {
			score = 2
		}
		if person.Identity() == r.speaker {
			score = 3
		}
		if score > rank {
			pub, who, rank = camera, person, score
		}
	}
	if screen != nil {
		return screen, sharing
	}
	return pub, who
}

// choose puts in the picture what should be there.
func (r *recording) choose() {
	r.mu.Lock()
	defer r.mu.Unlock()
	pub, person := r.best()
	now := time.Now()
	if pub == nil {
		if r.next != nil {
			_ = r.next.pub.SetSubscribed(false)
			r.next = nil
		}
		if r.shown != nil {
			_ = r.shown.pub.SetSubscribed(false)
			r.shown = nil
			r.lastBlack = time.Time{}
		}
	}
	if r.shown == nil && now.Sub(r.lastBlack) >= time.Second {
		r.lastBlack = now
		r.write(videoTrack, now.Sub(r.started).Milliseconds(), true, black)
	}
	if pub == nil {
		return
	}
	if r.shown != nil && r.shown.pub == pub {
		if r.next != nil {
			_ = r.next.pub.SetSubscribed(false)
			r.next = nil
		}
		if now.Sub(r.lastKey) > keyEvery {
			r.lastKey = now
			r.shown.person.WritePLI(r.shown.ssrc)
		}
		return
	}
	if r.next != nil && r.next.pub == pub {
		if now.Sub(r.next.asked) > pictureLate {
			// Let go and asked for again on the next round.
			_ = pub.SetSubscribed(false)
			r.next = nil
		}
		return
	}
	still := r.shown != nil && visible(r.shown.person, r.shown.pub.Source()) == r.shown.pub
	if still && pub.Source() == livekit.TrackSource_CAMERA && now.Sub(r.changed) < holdPicture {
		return
	}
	if r.next != nil {
		_ = r.next.pub.SetSubscribed(false)
	}
	r.next = &picture{pub: pub, person: person, asked: now}
	if err := pub.SetSubscribed(true); err != nil {
		r.log.Warn("could not ask for a picture", "error", err)
	}
}

type beat struct {
	Bytes int64 `json:"bytes"`
	Ms    int64 `json:"ms"`
}

type ending struct {
	Parts  int    `json:"parts"`
	Bytes  int64  `json:"bytes"`
	Ms     int64  `json:"ms"`
	Reason string `json:"reason"`
	Broken bool   `json:"broken"`
}

// heartbeat says it goes on, and hears whether it may: the room left is Grafito's to know.
func (r *recording) heartbeat() {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.stopped:
			return
		case <-ticker.C:
		}
		var answer struct {
			Stop string `json:"stop"`
		}
		err := r.app.send(http.MethodPost, "/beat", encode(beat{r.bytes.Load(), time.Since(r.started).Milliseconds()}),
			"application/json", &answer)
		if _, no := err.(refused); no {
			r.stop("refused")
		} else if err == nil && answer.Stop != "" {
			r.stop(answer.Stop)
		}
	}
}

func (r *recording) run() {
	defer close(r.finished)
	go r.heartbeat()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	var pieces int64
	alone := time.Now()
	for round := 0; ; round++ {
		select {
		case <-r.stopped:
			r.finish()
			return
		case <-ticker.C:
		}
		// By the clock, not by the ticks: a late one is made up for.
		for due := time.Since(r.started).Milliseconds() / 20; pieces < due; pieces++ {
			packet, err := r.mixer.next()
			if err != nil {
				r.log.Error("could not mix", "error", err)
				continue
			}
			r.mu.Lock()
			r.write(audioTrack, pieces*20, true, packet)
			r.mu.Unlock()
		}
		if round%10 == 0 {
			r.choose()
		}
		if len(r.room.GetRemoteParticipants()) > 0 {
			alone = time.Now()
		} else if time.Since(alone) > emptyFor {
			r.stop("empty")
		}
	}
}

func (r *recording) finish() {
	ms := time.Since(r.started).Milliseconds()
	r.room.Disconnect()
	r.mu.Lock()
	header, err := r.file.finish()
	total := r.file.written
	r.file = nil
	r.mu.Unlock()
	if err != nil {
		r.upload.fail(err)
	}
	parts, err := r.upload.finish(header)
	if err != nil {
		r.log.Error("not everything was sent", "error", err)
	}
	end := encode(ending{Parts: parts, Bytes: total, Ms: ms, Reason: r.reason, Broken: err != nil})
	err = insist(10*time.Minute, func() error {
		return r.app.send(http.MethodPost, "/end", end, "application/json", nil)
	})
	r.log.Info("recording ended", "reason", r.reason, "ms", ms, "bytes", total, "error", err)
}
