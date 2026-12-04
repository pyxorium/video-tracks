# Video tracks

A **video track** is a piece of video (a live song, a clip) kept with its media in its author's own atproto account. It
is a record of the kind `cafe.thunderbird.video.track`, the sibling of
[`cafe.thunderbird.audio.track`](https://github.com/pyxorium/audio-tracks): the same basic fields and the same
`recording` section (worded for any event: a concert, a talk, a lecture), with `durationMs`, `tags` and
`contentRights` named as in Streamplace's `place.stream.video` so the two are easy to index together, with the video stored as **MUXL** pieces (DASL's deterministic MP4: one piece per second and
track, each its own blob with its own address). A player can then fetch only the seconds it plays, check each piece
against its address as it arrives, play the sound alone (Listen only), and join every piece back into MUXL's flat MP4,
byte for byte. In Raku the video renderer tile plays these records, as Tracks plays songs.

This repo holds the video family's lexicons (`cafe.thunderbird.video.*`, published from thunderbird.cafe), the script
that publishes them, the script that makes a video's media with MUXL, and the script that publishes a video's record.
The first video: Waxahatchee, "Fruits of My Labor", live at Red Rocks Amphitheatre, May 3 2022 (`videos/waxahatchee-fruits/`).
The second: the Otis Taylor Band, "One More Short Song", live at Dazzle, Denver, June 1 2017 (`videos/otis-one-more-short-song/`).

**Try them in Raku:** [Fruits of My Labor](https://raku.lexicographer.space/#t=at%3A%2F%2Fpyxorium.com%2Fcafe.thunderbird.video.track%2F3n3dr2mezr2oa&a=0)
(Waxahatchee at Red Rocks, 1:20) and [One More Short Song](https://raku.lexicographer.space/#t=at%3A%2F%2Fpyxorium.com%2Fcafe.thunderbird.video.track%2F3n3falxkk4kp4&a=0)
(the Otis Taylor Band at Dazzle, 4:37). Raku plays them with **Videos**, a renderer tile from
[pyxorium/renderer-tiles](https://github.com/pyxorium/renderer-tiles) that fetches one second at a time and checks every
piece against its address.

## The record: `cafe.thunderbird.video.track`

`lexicons/cafe.thunderbird.video.track.json`. Record keys are TIDs.

| Field | | |
|---|---|---|
| `title` | required | the video's title (for a live song, the song) |
| `format` | required | how the media is stored: `muxl` (the `muxl` section). Players skip formats they don't know |
| `createdAt` | required | when the video was added |
| `artist`, `album`, `description`, `imageBlob`, `recording` | optional | as in `cafe.thunderbird.audio.track`, worded for any event: `artist` is whoever is performing or speaking, `album` the show, tour, series or event (`imageBlob` is the card picture) |
| `durationMs` | optional | the length in milliseconds (as Streamplace's `place.stream.video`) |
| `tags` | optional | up to 20; plain words or `group:value` as Streamplace does (`event:concert`, `lang:en`) |
| `contentRights` | optional | `creator`, `copyrightNotice`, `copyrightYear`, `license`, `creditLine`: Streamplace's field names and license values (`place.stream.metadata.contentRights#all-rights-reserved`, `#cc-by_4__0`, …), copied so the lexicon stands alone |
| `width`, `height` | optional | in pixels |
| `muxl` | for `muxl` | `index` (index.json: each piece's start, duration, size and address), `header` (the flat MP4's header), `flat` (the flat MP4's `cid` and `size`), `tracks` (each: `kind`, `codec`, `init`, `segments`: every piece, in order) |
| `poster` | optional | the picture shown before it plays: the first frame, so nothing jumps when it starts |
| `credits` | optional | names to credit, each `{ role, name }`, for example `Written by` Lucinda Williams |
| `links` | optional | up to 4 web pages, each `{ label, url }` (https); a player shows them as plain labelled links |

Every file is a blob the record lists, so the account server keeps it. Anyone can write one, with any tool. Videos are
public, like everything in an atproto account: put up only video you may share.

## Making a video's media (`scripts/make-media.mjs`)

Node 22 and ffmpeg, and `muxl.wasm`: the prebuilt WASI build of Streamplace's MUXL tool, `go/muxl.wasm` in
[streamplace/muxl](https://github.com/streamplace/muxl). Clone it beside this folder as `s2pa-muxl` (so it's at
`..\s2pa-muxl\go\muxl.wasm`, where `make-media.mjs` looks), or name it with `--wasm`. A video
is a folder in `videos\` with a `video.json`: `clip` (the encoded clip, relative to the folder: H.264 with a keyframe
every second, see the encode below), `cardAt` (the second the card picture comes from) and `record` (the record's own
fields). In this folder:

```
npm run media
npm run media-check
```

(the same as `node --no-warnings scripts/make-media.mjs waxahatchee-fruits`, with `--check` for the second). For
another video, name its folder:

```
node --no-warnings scripts/make-media.mjs otis-one-more-short-song
node --no-warnings scripts/make-media.mjs otis-one-more-short-song --check
```

`cardAt` can fall between whole seconds (the second video's is 221.45: 3:41, frame 13 of that second). It writes
`videos\<name>\media\` (each track's `init.mp4` and pieces, `header.mp4`, `index.json`), `poster.jpg` (the first
frame) and `card.jpg` (the frame at `cardAt`), both 960 × 540. `--check` runs MUXL twice and says whether every byte
matched. Each MUXL command runs in a process of its own, and one that crashes is run again (up to three times): MUXL
makes the same bytes every time. The media isn't committed (git ignores it): it's made again from the clip, byte for
byte, and `published.json` keeps the addresses.

Each line of `index.json` (the header, the flat MP4, each init and piece) gives the file's `sha256` (hex), its
`blake3` (hex, since Dec 4) and its `cid` (the sha-256 address it gets as a blob). The BLAKE3 is how iroh names the
same bytes, so an iroh node holding the files (`sendme`) can be asked for each one by what it is, wherever and under
whatever name it sits (the BLAKE3 round, `claude/muxl-blake3-round-notes.md`; muxl-iroh-gateway 0.2.0 asks this way).
Players ignore the field and keep checking sha-256.

### Labelling a video made before Dec 4 (`scripts/label-blake3.mjs`)

Adds the `blake3` labels to an existing video's `index.json` without touching its pieces (their addresses, their blobs
and any S2PA signatures stay as they are), exactly as `make-media.mjs` now writes them. It checks every file against
its line first (size and sha-256, and the flat MP4) and stops with nothing written on any difference; the old
`index.json` goes to `backups\`. Then `publish-video.mjs` updates the record in place, uploading only `index.json`.

```
node scripts/label-blake3.mjs doodle-oop --dry-run
node scripts/label-blake3.mjs doodle-oop
node scripts/publish-video.mjs doodle-oop --dry-run
```

The concert's encode (in `C:\thunderbird-cafe\muxl-concert`, from the phone's original; CRF 24 chosen from a test
encode, 3.3 Mbit/s; the fades chosen by ear in `C:\thunderbird-cafe\muxl-concert\fade-tuner.html`: the sound in over
0.75 s, out from 1:18.25 over 1.75 s, the picture to black from 1:19 over 1 s):

```
ffmpeg -i "waxahatchee-fruits-orig.mp4" -map_metadata -1 -c:v libx264 -preset slow -crf 24 -maxrate 4.5M -bufsize 4.5M -profile:v high -pix_fmt yuv420p -vf "scale=-2:720,fade=t=out:st=79:d=1" -r 30 -g 30 -keyint_min 30 -sc_threshold 0 -af "afade=t=in:st=0:d=0.75,afade=t=out:st=78.25:d=1.75" -c:a aac -b:a 256k -ar 48000 -movflags +faststart waxahatchee-720p-crf24-faded.mp4
```

The second video's encode (in `C:\thunderbird-cafe\otis-taylor-dazzle`, from an Olympus LS-20M's original, already
1280 x 720 at 29.97 fps). At 29.97 fps there is no frame exactly on each second, so instead of `-g 30` (whose pieces of
1.001 s would drift off the seconds) a keyframe is forced on the first frame at or after each whole second: a piece is
29 or 30 frames and starts at most one frame after its second, which is what the seconds bar counts on. CRF 24 from a
test encode; the same fades as the concert, measured from the end of the tracks (277.34 s of picture, 277.35 s of
sound):

```
ffmpeg -i "otis taylor clip 1.mp4" -map_metadata -1 -c:v libx264 -preset slow -crf 24 -maxrate 4.5M -bufsize 4.5M -profile:v high -pix_fmt yuv420p -force_key_frames "expr:gte(t,n_forced*1)" -sc_threshold 0 -vf "fade=t=out:st=276.34:d=1" -af "afade=t=in:st=0:d=0.75,afade=t=out:st=275.6:d=1.75" -c:a aac -b:a 256k -ar 48000 -movflags +faststart otis-720p-crf24-faded.mp4
```

### A signed video (S2PA)

A video whose pieces are signed (S2PA, `claude/s2pa-video-plan.md`): its `video.json` also has `signed`, the folder
of the same clip's signed pieces, relative to the video's folder (`track1-0001.m4s` … picture, `track2-0001.m4s` …
sound, as `C:\thunderbird-cafe\muxl-signed\sign-pieces.mjs` writes them, after signing with the account's key and
checking every piece with `muxl verify`). `make-media.mjs` runs MUXL on the clip as for any video, then checks that
each signed piece is exactly a C2PA box followed by its own unsigned piece, byte for byte (so the pieces are this
clip's), and uses the signed bytes: in `media\`, in `index.json` (sizes and addresses; `"signed": "s2pa"`) and in the
flat MP4. The flat MP4's header is made for the signed pieces with `muxl metafile` and `muxl flat-header` (`muxl
wrap` crashes on a clip this long; the header is the same as `segment --flat` makes). The first signed video,
"Doodle-Oop" (`videos\doodle-oop`), from thunderbirdwine.bsky.social's `s2pa` key:

```
node --no-warnings scripts/make-media.mjs doodle-oop --wasm ..\muxl-signed\muxl.wasm
```

Its encode (in `C:\thunderbird-cafe\muxl-signed`, from the phone's original: 0:03 to 1:19; the phone's wrong
rotation flag cleared; 29.75 fps, a keyframe forced on the first frame at or after each second; both tracks reset to
start at 0 after the trim, since ffmpeg 8 otherwise starts the picture a frame late; the fades from
`C:\thunderbird-cafe\muxl-signed\fade-tuner-doodle.html`):

```
ffmpeg -display_rotation:v:0 0 -noautorotate -ss 3 -i "20180609_211320.mp4" -t 76 -map_metadata -1 -map 0:v:0 -map 0:a:0 -c:v libx264 -preset slow -crf 24 -maxrate 4.5M -bufsize 4.5M -profile:v high -pix_fmt yuv420p -vf "setpts=PTS-STARTPTS,scale=-2:720,fade=t=out:st=74:d=2" -force_key_frames "expr:gte(t,n_forced)" -sc_threshold 0 -af "asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.75,afade=t=out:st=73:d=3" -c:a aac -b:a 256k -ar 48000 -movflags +faststart "doodle-oop-720p-crf24-faded.mp4"
```

A long video makes a large record: every piece is a blob the record lists. The second video's 278 pieces per track
come to about 75 KB of record (the concert's 80, about 22 KB). atproto's guidance is to keep records to a few dozen KB
and at most 1 MiB, so a video of much more than ten minutes would want another shape.

## Publishing a video's record (`scripts/publish-video.mjs`)

From pyxorium.com, with an app password for that account. In this folder:

```
node scripts/publish-video.mjs waxahatchee-fruits --dry-run
$env:BSKY_APP_PASSWORD = Read-Host "App password"
node scripts/publish-video.mjs waxahatchee-fruits
```

It refuses before sending anything if a file isn't the one `index.json` lists, if `header.mp4` and the pieces don't
join into the flat MP4, if a file is over 1 MB, or if the poster or card picture is missing. It uploads the files
(four at a time), writes the record with each blob labelled as the server stored it, reads the record back, then
`index.json` and the first video piece (their addresses checked), and writes `videos\<name>\published.json` (commit
it). Run again, it updates the same record in place (only new files uploaded; a backup of the old record in
`backups\`). A tile post names the record by address and CID, but Raku and the blog play a video post's latest
version by its address (the CID is only a note), so an update in place keeps posts working.

## Publishing the lexicons

The names belong to thunderbird.cafe: a TXT record at `_lexicon.video.thunderbird.cafe` with the value
`did=did:plc:6vxjigxrqizmbo56gojxico3` says so. Then, in this folder:

```
node scripts/publish-lexicons.mjs --dry-run
node scripts/publish-lexicons.mjs
```

Each lexicon is written as a `com.atproto.lexicon.schema` record in thunderbird.cafe's repo (key: its NSID), only when
it is new or changed, and read back to check. `published.json` (at the top) records what was published: commit it.

## Tests

```
npm test
```

The lexicon and both publish scripts against stand-in account servers; MUXL's runner (a crash is run again); the MP4
reading; signed pieces (a signed piece of another clip, an unsigned, missing or extra one all stop
`make-media.mjs`); BLAKE3 against the official implementation's answers; labelling an index (on a small made-up
folder; Doodle-Oop's record updated in place when its media is here); and, once a video's media has been made, the
media itself (every file's size and address and, where labelled, BLAKE3 (Doodle-Oop's must be), the flat MP4, each
video piece starting within a frame of its second, the pictures).

## Files

| | |
|---|---|
| `lexicons/` | the lexicons, one file each, named by NSID |
| `videos/<name>/video.json` | a video: its clip, card frame and record fields (and `signed`, for a signed video); `published.json` once published |
| `scripts/make-media.mjs` | makes a video's MUXL media, poster and card picture |
| `scripts/label-blake3.mjs` | adds BLAKE3 labels to a video's `index.json` made before Dec 4 |
| `scripts/publish-video.mjs` | publishes a video's record from pyxorium.com |
| `scripts/publish-lexicons.mjs` | publishes the lexicons from thunderbird.cafe |
| `scripts/lib/` | MUXL's runner, MP4 reading, content addresses, BLAKE3 (copies or plain code, so no packages are needed) |
| `published.json` | the lexicons as published (written by the lexicon script) |
| `test/` | the tests (`test/fixtures/`: audio-tracks' lexicon, to compare the shared fields) |
