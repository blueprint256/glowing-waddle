# Design engine (designed posters)

## One picture system

A post's picture comes from one place, **Create with AI** on the post, with two choices:

- **Poster** (the default): this engine. The post's brief, the brand's real logo files, colours
  and fonts, chosen partners and photos, designed and checked. One shape: a 4:5 portrait social
  poster. Every line stays editable (type on it, or describe a change; edits are free).
- **Photo**: a picture with **no words** from the image model, for posts where the caption says
  it all. Its words come from the `generate-photo` command when an admin sets one, else the
  built-in prompt; every photo prompt ends with a no-words rule. The old `generate-poster` command
  is no longer used.

**No photo?** A poster can have its imagery imagined instead ("No photo? Let AI imagine the imagery"
in the panel; `ai_photo` in the connector). No separate picture is made: Seedream draws the
photography the brief describes as part of designing the poster. Each option is designed in a
different direction, so they look clearly different.

Changing a picture follows what it is: a designed poster is changed by this engine (the post's
`image/change` route hands it over), a photo by the image model. Both share one monthly
allowance of **AI pictures** (a poster, however many options and edits, counts once).

**Plan with AI** writes each planned post's picture into its brief ("Poster facts: headline idea,
date, time, place, figures", only facts given) so a poster can be made straight away and people
can read and correct the facts first. **Blue and the connector** use the same engine:
`generate_task_poster` (waits up to about 2 minutes, then `poster_status`), `create_task_photo` and
`change_task_picture`. `ai_setup_status` and Settings › AI show the engine's health
(`GET /api/design/admin/status`): the fal.ai and Claude keys, the renderer, and the model used for
each step.
## How a poster is made

Every poster is a **scene**: a stack of layers code draws (`design/scene.ts`). There is no library
of templates, and no step anywhere that reads a layout back out of a picture. Every number in a
scene comes from a measurement or from the brief.

| Layer | What it is |
| --- | --- |
| backdrop | the designed poster with its words taken out — its photography, colour fields and graphic shapes in one picture — or a plain colour or gradient drawn in code |
| shape | colour blocks, bands, circles, pills, slanted panels and arches, drawn in code |
| text | the real words (eyebrow, headline, subhead, details, button, badge, contact), set in the brand's fonts at the size and place they were measured at; a phrase marked with *stars* takes a second brand colour |
| logo, partners | the real logo files (with their versions and clear space) and one strip of partner logos, in the slots the image model marked for them — or, when a marker can't be read, in the band along the foot |
| photo | a real photo's own pixels in a frame, used by the plain poster built in code when there are no AI keys |

Once per run, then once per option (`services/designPoster.ts`, `design/poster.ts`):

0. **The words, first.** Claude Haiku writes the poster copy from the brief — a language model doing
   a language job. Every date, time, place, name and figure is the brief's own; it never invents one.
   All the options share the copy, so they carry identical facts. Without a Claude key the brief is
   read into copy in code instead (`design/brief.ts`): shorter and plainer, still the brief's facts.
1. **The design.** **Seedream 5.5** on fal.ai designs the poster *around those exact words*, at
   1024×1280 (4:5), with the real photographs as references — up to two, because references are
   charged for one by one and compete with each other — and the brand palette in the prompt. It is
   told to **draw no logo of any kind**: a logo is a trademark, and a model's version of one is
   always close and wrong. Because the type is part of the composition rather than laid on
   afterwards, its posters read as designed; and because a fresh direction goes in with every
   option, no two are alike.

   **It is told what the type will be.** The real typeface goes in afterwards, at the size and in the
   place the design drew, and our words keep the lines they were drawn on and come down in size
   until they fit. So a headline drawn in a narrow grotesque and set in a wide serif comes out a good
   deal smaller than intended — the first live run lost half its headline that way. The brief names
   the brand's faces and describes their shape, so the design is drawn for type that will fit it.

   Every direction it can be given is one this engine can reproduce. Four were taken out after the
   first runs: a headline breaking out past the edge (words off the poster, which drops the design),
   one word far larger than the rest (sizes inside a line, which the headline can't hold yet),
   lettering drawn as the artwork (letterforms no font can stand in for), and a badge or oversized
   punctuation mark (type the measurement erases, with no words of ours to put back).

   **It marks where the logos go.** The model that composed the poster knows where a logo belongs in
   it; a strip along the foot, decided before the poster existed, does not. So it is told how many
   logos there are — the organisation's own, and each partner — and asked to set the single word
   `LOGO`, and `PARTNER 1`, `PARTNER 2` and so on, at the place and the **height** each logo should
   have. Those are words, so step 2 measures and erases them like any other type, and what comes back
   is a box per logo in the design's own composition. **Words only, and nothing drawn around them**:
   the erase takes off type and nothing else, so an outline or a plate drawn round a marker would
   still be sitting on the poster behind the real artwork — which is why the brief says so at
   length. A marker is a label set inside the space it labels, so its own glyph height is a fraction
   of what the design means the logo to be: the slot grows about the marker's centre to a logo's
   size, staying exactly where the design placed it, and its width is pulled back wherever it would
   run into the words.
2. **The measurement.** **Ideogram 3.0 Layerize Text** on fal.ai hands back the poster with its
   words removed, plus every line of type as data: where it sits, how big, what colour, which role,
   its alignment and line spacing. The brand's own font files go in as candidates for the match
   (`services/designFonts.ts`: the headline weight, a secondary heading, body, small print). A tier
   takes a font file **or** a font name, never both: the route refuses a request that sends both,
   so the file wins and the name is only sent when there is no file.

   The route answers twice over, and `design/measuredText.ts` reads the better of the two. Its
   `text_containers` carry boxes and nothing else — no size, no colour, no face — so a layout read
   from them alone comes out flat, every block sized from its own box. Its **`text_html`** states,
   for each line, the box, the size, the weight, the line spacing, the alignment, the colour, and
   the **font slot** it was set in (`font_h1`, `font_body`…). Those slots are the brand's own files,
   which is how the engine knows the brand's typeface was used: not by a name the route invents, but
   by the slot it took the file from. The overlay has a coordinate space of its own, so everything
   is scaled to the picture's pixels, and the separate lines of one paragraph are joined back into
   one block, because a headline broken over two lines is one thing to set, not two.

   The containers stand in only when there is no overlay. When neither can be read, the answer's
   **shape** and the overlay's **style** — field names, tags and CSS, never a poster's words — are
   written to the usage log, so a route that changes can be read and fixed rather than guessed at.
3. **The scene, in code.** The text-free picture becomes the backdrop. The logo markers come out of
   the pool first — they are instructions to us, not words on the poster — and then each field of
   our copy is matched **to the block that was drawn for it, by what that block says**. The
   measurement carries the words it read off the design, and those words are ours: the design was
   drawn around the very copy we are about to set. They are never used as text, because they are an
   image model's reading of type and carry its mistakes, but they are reliable enough to say *which*
   block is which, which is a far weaker claim than spelling. Only what cannot be matched falls back
   to size and position (largest is the headline, above it the eyebrow, and so on). Size order alone
   gets it wrong whenever a design sets a date large, which is a commonplace of poster design.

   **The colours are the design's.** A measured colour is corrected to a brand colour only where it
   was plainly that colour drawn imprecisely; otherwise it is written onto the poster exactly as
   drawn. Moving every colour to whichever brand role happened to be nearest was substitution rather
   than replication, and it was the real cause of most of what the contrast check then complained
   about — the colour was changed, and the artwork was shaded to compensate for having changed it.

   Each box is given a little headroom and the renderer sets the words at the measured size, coming
   down from it only where the brand's own typeface needs the room. Each line is set in the face and
   at the weight it was drawn in — the measurement says which of the brand's font files it matched,
   the two headline slots being the display face and the two smaller ones the text face — rather than
   a face chosen by role. A phrase starred for emphasis takes a second colour only if the design drew
   one. A measured row can be one box whose type wrapped inside it, and its breaks are then unknown,
   so it is not held as one line; and the renderer lets go of a held break that would cost more than
   a fifth of the drawn size, since a break that expensive is a misreading rather than a decision.
   Words drawn in capitals are set
   in capitals — a design draws them with the letters themselves rather than with a style, so this
   is read from the drawn letters. The facts are set as the hierarchy they were drawn as: each line
   at its own measured size and in its own colour, the date large and the place small, and without
   the calendar, clock and pin icons the plain poster uses, which a measured design never drew.

   **The line breaks are kept.** A poster's line breaks are composition, not fitting: a headline
   drawn as "A SUMMER / WORTH REMEMBERING" was composed that way, and the break after "summer" gives
   the first line its weight and the second its fall. Re-wrapping those words to whatever happens to
   fit our box throws that decision away, and it is most of what made a rebuilt poster read as a
   template even when every other measurement was honoured. So each block remembers the lines it was
   drawn on, and our words go onto them (`design/poster.ts` › `lockBreaks`): where our words and
   the drawn words are the same count — the usual case, since the design was drawn around these
   very words — the break lands word for word; where they differ, the words are shared across the
   same number of lines in the same proportions, so a short opening line stays short. A break can
   fall inside an emphasised *phrase*: the stars are closed and reopened per line. A headline can
   come back from the reader in pieces — an unusual gap, one line set in another weight — and the
   roles fold those pieces into one headline; **every piece brings its own lines with it**, because
   dropping them crams the words of several drawn lines onto one row and the fitter then shrinks the
   whole headline to make that row fit. The renderer then
   **holds** those lines (`white-space: pre`) and brings the size down to suit, rather than moving
   the break to suit the size. Only if the smallest size still can't hold them does it let the hold
   go for that one block and wrap — and it reports that it did, because that is the one thing in the
   type that stops being a replica of what was designed.
4. **Draw, check, repair.** The scene is drawn in a sealed Chromium; every check runs; what fails is
   repaired the way a designer would (a smaller partner strip; a wider or taller box; boxes that give
   way to each other; words out of the logo's clear space), twice at most, then shorter words.

   **Contrast is never repaired.** The design chose its colours against its own artwork with the
   whole picture in front of it, and recolouring the words or shading the picture to make a ratio
   pass changes the design to satisfy a rule borrowed from web accessibility, where 4.5:1 governs
   body text on a screen; display type on a poster lives happily below it. The ratio is still
   measured and recorded, because it tells us when **our** words — a different length in a different
   face — have landed on a different patch of artwork than the colour was picked for. That is a
   replication fault, reported as one, and never put right by damaging the picture.
5. **Replication, then review.** Before anyone looks at the poster it is compared with the design it
   came from (`design/replication.ts`): for every block, what was drawn against what the renderer
   produced — the breaks held, the size kept, the place landed on — scored 0–100. This is the
   measure that matters, because **replication is the whole job**. It costs nothing, needs no model
   to look at the picture, and **never gates**: it orders the options, and it is recorded for every
   poster, kept or dropped ("Design · replication" in the usage log), so a fault in this engine can
   be found without paying for another run to find it. Then, with more than one option, Claude ranks
   them by looking at them.

## Fixing a poster without paying for another

The design and its type measurement are what a run costs. Everything after them — reading the
measurement, building the scene, drawing it, checking it, repairing it — is arithmetic and a
headless browser, and costs nothing. So **the lines as they were measured are saved with the
poster** (`doc.measured`), and any poster we have already paid for can be rebuilt through changed
code as often as we like:

```
npm run design:replay -- path/to/draft.json
```

It re-reads the saved measurement, rebuilds the scene through today's code, renders, checks, and
scores the result against the design it came from, printing what changed. A fault found in a run is
fixed and then checked against **that same run**, rather than against a fresh design that is a
different poster with different faults — and every run ever paid for becomes a permanent test case.
A poster that already has its measurement saved can be rebuilt from inside the app too, with
`rebuild: true` on a poster edit: nothing is drawn and nothing is measured, so it costs nothing, and
the colours are read off the design again so an improvement in reading them reaches it as well.

**Reading the colours.** The colour of each line is read off the design, never chosen. The type
measurement also returns the design with its type taken off, so the letters are found by what they
changed between the two pictures, whatever lies behind them, and their colour in the design is the
ink. The simpler reading — the most common colour in a box is the ground, and the ink is what stands
away from it — is kept only for when the text-free picture is missing: over a photograph it fails,
and on the second live run it read the crowd behind a cream headline as the ink and set the headline
near-black.

Drafts made before measurements were kept can still be re-rendered, which exercises the renderer,
the checks and the repairs, but not the part that reads the measurement. For those there is a
middle way: **measure the same design again** (`remeasure: true` on a poster edit). The image model
draws nothing — the design a person judged is kept exactly — and only the type measurement runs
again, about 9 US cents, with everything after it going through the engine as it is today. The
measurement is saved with the result, so that poster never needs paying for again either.

An option whose design or measurement fails is **dropped**, with the picture kept in the AI usage log
so the run can be read. It is never given a guessed layout: guessing one is what the engine before
this was doing, and it was what made good designs worse. When a design **is** dropped, the person is
told so on the post — quietly handing over a poster built in code, with no word of the design that
was made and binned, is how a fault here goes unnoticed for weeks.

**One design a run.** Seedream is asked once and Ideogram measures once (`DESIGN_OPTIONS` in
`services/designPipeline.ts`), deliberately, while the engine is being ironed out: a defect shows up
as itself instead of being hidden by a sibling option that happened to survive, and a run costs about
a third of what three cost. Raise it once replication is reliable.

**Matching is not forcing.** Ideogram matches the lettering it sees against the candidate fonts; it
does not promise to choose yours. So the share of lines that kept a brand face is recorded on every
poster ("Design · brand type match" in the usage log), and if most lines lost the match the person is
told rather than left wondering why the type looks unfamiliar. That share is measured against **every**
measured line, not only the ones that named a slot: counting only the latter made the number unable to
fail, since a file is sent for all four slots, so every line that named one had named ours and the
answer was always 100%. A line the route set in a face of its own names no slot, and that is exactly
the case the number exists to catch.

**No cut-outs.** Seedream draws the photography itself and decides what it does in the design — knock
the background out, cut two people out of three, let someone overlap an edge — and it does that better
than code can direct. So nothing here crops, keys or fits a photo. BiRefNet stays wired for one job
only: lifting a named real person off their background if a redrawn likeness of them will not do. That
path is not used by default; the hook is there if a real test shows likeness drifting on a named person.

**Without AI keys** (or when every option fails), a clean poster is made from the brief in code
(`fallbackScene`): the brief's facts become the words ("Call to action: …" becomes the button,
"Photo: …" notes stay off), stacked so nothing collides, in the brand's colours, with the post's
real photographs placed in frames.

**Cost per option**: the design about 3 US cents plus 1.2 cents for each reference, the type
measurement 9 cents, and the words about a tenth of a cent for the whole run. **About 13–15 cents an
option**, and with one design a run, that is the cost of a run.

## The checks (every option, before anyone sees it)

Words: every one present, none spilling its space, none off the edge, none overlapping another or
covered by something. Logos: present, not cut off, inside their clear space, partners all there and
not colliding. Photographs: present, and consent recorded for pictures of people. Contrast is
measured and reported but never acted on.

There used to be twenty-six of these and there are now seventeen. The ones that went were the ones
that second-guessed the design rather than checking our work: type too small, type over a person,
type across a photo's edge, a logo below *our* minimum height, a partner smaller than *we* would
have made it, a photo we judged too enlarged. The design decided each of those deliberately. What
survives all answers one question — **are the words accurate and the logos accurate** — which is
the only question this engine is entitled to ask.

**Only something broken stops a design** (`design/checks.ts` › `BROKEN`). These checks were written
when the engine chose its own layout, so every one of them was once a reason to throw a poster away.
That is the wrong gate now. The layout comes from a model that composes type and image together, and
most of what these checks object to is that model's judgement rather than a fault: type that sits over
a person is usually deliberate, a line set small is usually a hierarchy, and the logo's clear space is
**our** rule, not a defect in the design. Binning those posters threw away good work and left plain
layouts built in code being served in their place — which is to say, the design was being failed for
our own shortcomings.

So an option is dropped only for something a person would call broken on sight: words off the poster
or spilling their space, words or a logo covered, a logo or a partner missing or cut, a photo of
people with no consent recorded. Everything else is **scored, not gated** — it is repaired where it
can be, it costs the poster its place in the ranking, and the poster still reaches the person, because
a poster with middling contrast beats no poster at all.

Overflow is the check that matters most now, and it is why the renderer's type fitter is load-bearing:
the measured box was tight to the typeface the image model drew, and the brand's own face has its own
widths. The checks that concern photographs — running across a photo's edge, over a person or a face,
a photo enlarged too far — still run, and still apply to the plain poster built in code, which is the
only path that places a photograph in a frame.
## Brand (Settings → Brand)

One page per account, for every kind of organisation (NGOs, businesses, schools, clubs): who you
are and how you sound (the company information every AI feature reads), then how you look: the
logo and its versions, other logos (a programme, campaign or event), partner logos, colours,
fonts (bundled or uploaded), the contact line, guidelines and poster rules. The main logo is kept in
step with the company information's logo address, so every feature shows the same one; colours
written in the guidelines ("#4B2E1F") seed the kit.

**Clubs.** One tick box, "We're a Rotary or Rotaract club" (off by default), applies that brand
pack: colours limited to its palette, its fonts, and its logo rules. Nothing else in the app
changes, and nobody else sees anything of it.

**Uploaded fonts.** TTF, OTF, WOFF or WOFF2 up to 6 MB (checked by their bytes), up to 10 families
of up to 12 files; weight and italic are read from the file name ("Kawa-BoldItalic.ttf" → 700
italic, a variable font → all weights). They're stored in `brand-fonts/` (never swept), given a
family name of their own (`Brand custom-…`) and served to the renderer like any other file of the
poster. Screens fetch them signed-in, so they never need to be public. Removing a font puts
headlines and text back on the defaults; posters already made keep their pictures.

**Logo versions.** At upload each logo is trimmed (a white box is removed), and the luminance of its
outline is measured. On every poster each logo gets the version that reaches 4.5:1 against what's
behind it (3:1 at the least): uploaded versions first; for a one-colour logo the app also makes its
white and dark versions (the same artwork brand centres supply) and uses them only where needed.
If nothing reads, the logo sits on a light or dark plate. Logos are never otherwise recoloured.
## Editing

Every change is a new draft next to the one changed (`services/designEdits.ts`, `design/edits.ts`):

- **Typing** on the poster: any line, the details, the badge. A line the poster doesn't have yet
  (a subhead, a button) gets its own layer.
- **One tap**: headline size, swap the brand colours, drop a partner, or **design it again**.
- **Described** ("make it warmer", "move the logo to the bottom"): Claude Haiku turns it into
  operations on the layers. Changes that break a hard brand rule are explained instead.

A change to the **design itself** is not a nudge. The poster's photography and graphic shapes are one
picture, so there is nothing to crop or reframe; asking for a different composition, mood or treatment
draws the poster again through Seedream with the person's note added to the direction, keeping the
poster's words exactly as they are (`redesign`). Nudging a finished composition around is what made
posters worse before, and the engine no longer offers it. The photographs a poster was designed from
travel with its document (`references`) so a redesign can use them again.

## Cleaning up

A poster's own picture is deleted when its draft goes. Its side files (the designed poster before its
words were removed, and the text-free backdrop, in `design-backgrounds/`; cut-out people in
`design-cutouts/`; and the print PDFs of posters made by the older engine, in `post-prints/`) are swept
once a day: anything older than a week that no poster refers to is deleted. Cut-outs are also kept for
30 days after they're made, so the same photo isn't cut out twice. `DESIGN_SWEEP=off` skips it on an
instance. Brand font files (`brand-fonts/`) are never swept: the type measurement fetches them.
## Allowance

Posters and photos share one monthly allowance of **AI pictures** (`aiImagesPerMonth` in AppConfig,
default 30; per user in Admin › Users). A poster counts once however many options it has; poster
edits are free, and a poster's own AI steps (the words, the design, the type measurement, the review)
aren't counted again. An AI photo or a change to a photo counts one. The older `designs` allowance
(`aiDesignsPerMonth`) is no longer used.
## Deploying

1. Keys in **Settings › AI**. **fal.ai** is the one posters cannot do without: Seedream 5.5 designs
   them and Ideogram 3.0 measures their type (or `FAL_KEY` in `.env`). **Anthropic** writes the
   words, reviews the options and makes described changes; without it posters still work, from the
   brief read in code. **OpenAI** is only for AI photos now. Settings › AI › Poster engine says
   whether everything is ready.
2. `cd backend && npm install` (adds `playwright-core`).
3. A Chromium for the renderer: `npx playwright install chromium` (as the app's user), or a system
   Chrome with `DESIGN_CHROME_PATH=/path/to/chrome`. On Linux, `npx playwright install-deps chromium`.
4. Memory: about 8 GB for the server (Chromium plus image work). Posters render one at a time per
   instance by default (`DESIGN_WORKER_CONCURRENCY`).
5. Optional: a cut-out model on the server instead of fal.ai (`npm install onnxruntime-node`,
   `CUTOUT_MODEL=/path/model.onnx`, `CUTOUT_MODEL_KIND=birefnet|u2net`). Only the plain poster and
   the unused exact-person path need it.

Settings (`backend/.env`):

| Setting | What it does |
| --- | --- |
| `FAL_KEY` | fal.ai key (if not saved in Settings › AI) |
| `DESIGN_CHROME_PATH` | Chrome/Chromium to render with (else Playwright's own) |
| `DESIGN_BUDGET` | Most one poster may spend (US$); options come off the run before anything is spent |
| `DESIGN_WORKER=off` | Don't run the poster worker on this instance |
| `DESIGN_WORKER_CONCURRENCY` | Posters rendered at once per instance (default 1) |
| `CUTOUT_MODEL`, `CUTOUT_MODEL_KIND`, `CUTOUT_MODEL_SIZE` | A cut-out model file on the server (else fal.ai) |
| `DESIGN_SWEEP=off` | Don't run the daily clean-up of unused poster files on this instance |
| `DESIGN_DEV=1` | Reload the runtime files on every render |

## Checking it

```
cd backend
DESIGN_CHROME_PATH=/usr/bin/google-chrome DESIGN_PHOTOS=<folder> npx tsx src/scripts/designSelfTest.ts
```

Draws sample scenes (full-bleed photo with a fade, a slanted split over painted art, people breaking
out of an arch, a circle frame) into `/tmp/design-out`, and tests every pure step of the live path
with nothing spent: the design ask that goes to Seedream, the sizes Seedream will accept, measured
type becoming a scene, measured colours snapping to the brand, the brand-type match, the copywriter's
ask, the checks themselves, logo versions, uploaded fonts, repairs, edits, and the plain poster built
without AI. No AI calls. `DESIGN_ONLY=breakout` and `DESIGN_FORMATS=square` narrow it.
