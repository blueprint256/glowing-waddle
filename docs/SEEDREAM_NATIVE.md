# The Seedream-native idea, and the two measurements that decide it

The engine on `poster-engine` takes a design apart and rebuilds it: the image model draws the
poster, a second model measures where every line of type sits, and the engine re-sets the real words
in the brand's own fonts at those measurements. Nearly all of its complexity — line breaks, matching
a face, assigning roles, reading colours off pixels — exists only because of that taking apart.

The proposal on this branch is to stop taking it apart. The image model draws the poster with space
kept for the logos; it is then handed the real logo files and asked to place them itself; and our
part shrinks to checking what comes back. If it holds, most of the engine is unnecessary.

## What is actually known

Seedream 5.5 (9 November 2026) publishes **pixel-level preservation of unedited regions** across up
to 100 successive edits, native RGBA output, layer decomposition, and the best text-structure scores
of the current models. fal's own documented example for the edit endpoint is *"Seamlessly render the
logo in Figure 3 into the product design"* — so placing a logo from a reference is an intended use.

**But the preservation figure is about regions it was not asked to change.** A logo being placed is
the region it *is* asked to change, drawn afresh from a reference. Nothing published says how
faithfully a supplied mark is reproduced, and a hands-on review of a five-edit chain found one edit
that missed an explicit constraint. So the number everyone quotes does not answer the question this
idea rests on.

## Three bets, which can be taken separately

1. **The model draws the final words.** The largest simplification and the largest exposure: a club
   poster carries a date, a time and a venue, and a single wrong character cannot be repaired, only
   regenerated. Today it is structurally impossible to get them wrong, because real strings are set.
2. **The model places the logos.** A logo is a trademark, not a texture. The eye is unusually good at
   spotting a malformed letter in a mark it knows, and an approximated Rotary wheel is a licensing
   problem for the club rather than an aesthetic one.
3. **Approximate typefaces instead of exact ones.** This contradicts a requirement set at the start:
   a club that uploads its typeface would get something that resembles it.

A further structural difference, whichever way the bets go: **a generative composite can be retried
but not repaired.** Today a failed check moves a box or shrinks a size, deterministically and for
nothing. There, a failed check leaves regenerating, pasting the real logo over the top — which is
the existing engine — or shipping it.

## The two measurements

Both run against a poster that already exists, and together they cost less than a pound.

**The logos** (`POST /api/design/tasks/:id/posters/:ref/probe/logos`, about 6 cents). Takes the
design as it was drawn, with its marker words still on it — which is exactly what the proposed
pipeline would hand over — and asks the model to put the real logos where the markers are. Each mark
that comes back is then read against the file it was meant to be by a model that is shown both: it
describes what is in the crop first, letter by letter where there is a wordmark, and only then says
whether it is the same mark and what is wrong with it. Both pictures are saved at a size worth
looking at, because for a logo the eye is finally the judgement that counts.

Every run carries a **control**: one crop paired with a logo it is not. A model asked whether two
pictures match will tend to say yes, so a run whose control comes back anything but "different" has
measured the judge and not the poster, and its other answers should be thrown out.

This replaced a normalised cross-correlation, after four versions of it — brightness, edges, a search
over scale and position, alignment on connected components — each passed their synthetic cases and
then scored two plainly-correct marks at about zero. The fault was not in any one version. A mark
redrawn from a reference differs at every pixel while being the same mark, and the one thing that
would prove it is *not* the same mark, a broken letter in a wordmark, moves almost no pixels at all:
the measure was insensitive to what mattered and dominated by what did not. The correlation is still
computed and reported under `pixels`, because it costs nothing and `covered` still tells us whether
anything was placed at all, but it no longer carries a verdict. Reading costs a fraction of a cent
per mark, which is less than the arithmetic cost to get wrong.

**The words** (`POST /api/design/tasks/:id/probe/text`, 3 cents each). Draws a few plain posters from
copy that is hard in the ways a club's poster is hard — a date whose digits must all be right, a time
with a colon and an en dash, a place name with a comma and two proper nouns, an ampersand. Nothing
judges the result automatically: reading stylised display type is exactly what is not reliable enough
to settle this, so the posters are returned to be read and counted.

## What the probes found

**The logos: the idea works.** For 6.6 cents, the model took its own poster plus the two real logo
files, removed both marker words and placed the marks as a lockup with a divider between them — a
composition decision nobody asked for — and left the rest of the poster alone. The published
preservation figure is about regions the model was *not* asked to change, so it was not safe to
assume it covered a mark being newly placed; on this evidence it largely does.

**The words: it spells what it is given and invents what it isn't.** Six posters, thirty-six
requested lines, read character by character at full resolution:

· **36 of 36 requested lines were spelled correctly.** Every date digit, every colon and meridiem,
  the en dash, the comma in the place name, the ampersand. Not one character wrong in any poster.
  The worry this probe was built to test — that a venue name or a date could not be trusted to drawn
  type — is not borne out.
· **Two of six posters added text nobody asked for, and the surplus is where the nonsense is.** One
  invented a word, "Resperuatly", and set it under the venue. The other set the club's own name
  twice and misspelled the second copy, "Rotapact". In both the requested lines themselves were
  perfect; the garbage was entirely in the addition.
· **One of six had a typographic fault**: the venue line set at two different sizes mid-line.
· Two of six added small icons despite being told no emblem of any kind.

That asymmetry is the finding, and it is a lucky one. A misspelling *inside* a requested line would
be close to undetectable automatically — reading stylised display type reliably is exactly the thing
we said we could not do. Surplus is the opposite: we know precisely which lines were asked for, so
anything else on the poster is surplus by definition, and a check only has to notice that there is a
block that matches nothing we asked for. It does not have to read it correctly to know it should not
be there. And removing it is the same operation the logo probe showed working cleanly — the model
took the marker words off that poster and disturbed nothing else.

So the shape of the Seedream-native pipeline the probes support is: draw → read the text blocks and
compare them against the set that was asked for → if there is surplus, one edit round to remove it →
read again. Two things are still unmeasured and should not be assumed. The brief has since been
hardened to forbid surplus by name and state the line count (`textPrompt`), which may remove the
problem at source for nothing — untested. And if it does not, a surplus rate near one in three means
most posters need a second round, which is about 3 cents and an edit fee each: that is the number
that decides whether this is cheaper than the current engine, not the first draw alone.

## What is reusable either way

The copywriter, the direction vocabulary, the brief, the brand kit and its logo variants, the job and
draft plumbing, and the checks that matter — are the words accurate, are the logos accurate — all
carry over. What this branch would drop is the measurement reader, the scene model, the HTML
renderer, the line-break lock, role assignment and the colour reading. That is a large deletion, but
it is the part that has caused the trouble.

## Can Seedream's layerize replace Ideogram? No — it costs more, and the plate isn't clean

This was logged here as the finding that would apply to both branches: if 5.5's layer decomposition
returned usable text layers it would replace Ideogram in the existing engine too, 9 cents of a
14-cent run. Researched against the vendors' own documentation, the answer is no, on two counts.

**It bills per layer, and Ideogram bills per call.** fal exposes it as
`bytedance/seedream/v5.5/layerize`: 1.2 cents for the input, then 3 cents for *every* returned
output — the base image included — at our resolution. Ideogram's 9 cents is flat however many blocks
of type the poster carries. The decisive detail is that Seedream groups recognised text **by block,
not by line**, so measuring a poster with a headline, a subhead, a details stack and a call to
action needs one layer per block: base plus five or six, which is 19 to 22 cents on fal. A published
hands-on run of one real campaign poster came back as a base plus eight layers and was billed about
20 cents. Going direct to BytePlus (2 cents an output) or Segmind (2.1 cents) only brings it to
about 15 cents. No provider gets it under Ideogram's 9 at our block count. The hoped-for saving is
in fact a doubling, and the premise that "Ideogram is the expensive one" has it backwards: per block
of type, flat billing is the cheap shape for a poster.

**The base is inpainted, but not reliably text-free.** Ideogram's output field is documented as the
background *with text removed*, which is what the engine re-sets type onto. Seedream's base is an
inpainted plate — the vendors are consistent that regions hidden behind extracted elements are
painted back in — but the same hands-on run found one of four text blocks (a button) still baked
into the base, and ByteDance's own guidance warns there is no guarantee every piece of text can be
split into its own layer. For us that is not a warning-level fault: our words would be set on top of
ghost type, which is doubled text, and the block most at risk is button-shaped — which is what our
call to action is.

Two smaller gaps, for completeness. **Font size is not a field**: the OCR returns per-line boxes,
`foreground_color`, a `bold` flag and a `similar_font_family`, but no size, so the engine would have
to derive size from box height — workable, but it wobbles with which ascenders and descenders happen
to be in the string. And there is **no way to supply our font files**; Ideogram takes them per tier
and reports which matched. That second one is diagnostics rather than function, since the engine
re-sets in the brand font regardless, and it should not be oversold as a blocker.

What is genuinely better there: the OCR gives explicit per-line boxes inside a block, which is the
thing we had to infer with an em-per-character heuristic after a measured "row" turned out to be one
internally-wrapped box. If we ever revisit this, that is the part worth wanting.

Worth fixing either way: `FAL_PRICES` tiers Seedream at `mp > 1.6 ? 0.0405 : 0.03`, and fal's pages
now say 3 cents up to about 2.6 megapixels, above which the edit page says 5.25 cents and the
layerize page says 4.05 cents — the two pages disagree with each other and both disagree with us.
Nothing is mis-billed today, because a 1024x1280 poster is 1.31 megapixels and lands in the 3-cent
tier whichever boundary is right, but the figure is wrong and would bite on any larger format.

## The chain, built

`backend/src/services/designNative.ts` runs the three stages end to end, reachable at
`POST /api/design/tasks/:id/native`. It reuses the engine beside it wherever that engine was never
the problem: the same copywriter, the same six-axis direction, the same `posterPrompt` — which
already sets the real words *and* marks the logo positions with marker words, so stage 1 needed no
new prompt at all. What it drops is the middle: no type measurement, no scene model, no line-break
lock, no role assignment, no colour reading, no headless render. The design keeps the type it drew.

Then the real logos go in, using the prompt the logo probe measured at 6.6 cents. Then the finished
poster is read back and compared with the lines the copy asked for, and anything else on it is
surplus by definition. A marker word the placement failed to remove is reported as itself rather
than as a mystery line.

Surplus gets **one** removal round, naming the offending words one by one rather than asking the
model to decide what belongs — the whole point of having read the poster first is that we can say
precisely which words to take. A second round would be a model arguing with itself over a poster
that is already mostly right, and every round is another chance to disturb it. The round is kept
only if it helped: one that takes a line off and loses two of ours has made the poster worse, and
the poster before it is still there to fall back to.

Roughly 3 cents to draw, 6.6 to place, a fraction of a cent to read, 3 more only if something has to
come off — about what one run of the current engine costs, with Ideogram's nine cents gone.

## Known faults, parked

Recorded from the first clean native run (8.4 cents, two calls, no removal round, logo intact) so
they are not rediscovered later. None is being fixed yet.

**Legibility is unchecked, and it showed.** The subhead was set grey on a dark photograph and is
close to invisible; the details block sits small and white over a busy part of the image; the logo
is dark terracotta on dark wood. This is the real cost of the architecture and it was understated
when it was argued for. The engine beside it runs seventeen checks — contrast, overflow, overlap,
text-covered, clear space — every one of which depends on having set the type ourselves. The native
chain runs one: is the text there. Surplus was one fault of seventeen, and we replaced the suite
with a presence test. Putting legibility back means reading contrast off the finished picture
rather than off a scene we built, which is the measurement already solved once in `inkColour.ts`.

**The writer still drops the facts that matter.** With room for six detail lines it used four, and
spent them on the club name, the date, the time and the venue — no ticket price, no dress code. The
cap that forced this is fixed; the judgement about what a reader needs in order to act is not. The
instruction to keep price, deadline and dress code is in the brief and did not win.

**The direction is treated as a suggestion.** The run drew "Swiss international style — a hard grid,
immaculate spacing, nothing decorative" and produced a full-bleed photographic poster. A good one,
but not the thing asked for. That bears directly on how much creative control the vocabulary
actually has, and it should be measured rather than assumed before more axes are added to it.

## Swapping the picture: it works, and it does more than it was told

One finished poster, one portrait handed over, 8.4 cents. Every word survived: nothing lost, nothing
gained, same wording, same places, same colours, same lettering, logo untouched. On the words alone
this is the cleanest result any probe here has produced.

What it actually did is more interesting than what it was asked. It was told to replace the
photograph with the person. It did not paste her over the picture: it **put her into the scene** —
seated at the terrace table, lit by the lanterns above her, the three standing figures taken out,
her green blazer and gold necklace carried across and relit for the warm light. That is the better
reading of the intent, and nobody asked for it.

The caveat is the one that matters for a real guest of honour. The face in the poster is the same
person, but it is **re-rendered, not reproduced**: a different pose, different lighting, a likeness
rather than the photograph. At the size she occupies here — about 130 pixels across in a 1024-wide
poster — that passes easily and looks like a photograph of her taken that evening. It is not safe to
assume it holds at centrepiece scale, and it is not the same thing as her own photograph. For a
named person whose face the audience knows, the honest options are to test this at the size they
will actually appear, or to composite their real cut-out and let the model build the scene around
it; what this probe shows is that the second step — building a scene around a supplied person — is
something the model does willingly and well.

## The Rotaract run: four marks, and the sponsor problem

First run against a real client's brand kit — Rotaract Club of Kampala East, cranberry signature,
club logo plus three sponsors. Four marks to place, which is the ordinary case for a club gala and
the hardest placement asked of it so far. 16.2 cents.

**The design is the best of any run here.** Cut-paper collage, torn edges, two photographs layered
with real depth, the headline carried across cranberry, gold and royal blue, a left column of
details ruled in brand colours, the club signature clean at top left. Legibility is far better than
the dark poster before it, because the type sits on cream panels rather than on photography.

**The sponsors are the problem, and it is not a fidelity problem — it is a size problem.** Bank of
Africa supplied a lockup 1589 by 212 pixels; it was placed about 72 pixels wide, a reduction of
more than twenty times. At that size the second line of the lockup is sub-pixel. The reader
transcribed it as "BACE GROUP" where the file says "BMCE GROUP", and the honest reading is that
nobody — reader or person — can tell from the poster which it says. For a sponsor that is the one
thing that must not happen: they are on the poster to be recognised. Whether the mark was faithfully
reproduced is unanswerable at that size, and unanswerable is not good enough for someone else's
trademark.

Two things follow. A minimum legible size for a placed mark has to be stated in the placement
prompt and checked afterwards, against the mark's own proportions rather than a flat number. And
`judgeLogo` exists and is not wired into the native chain at all — the chain places marks and never
looks at them.

**One fault of ours, caught by its own safety net.** The design set the headline over four lines,
"Night" / "of a" / "Thousand" / "Lanterns". Two of those are under six characters, and the
character-length floor guarding short fragments meant neither matched "Night of a Thousand
Lanterns", so the chain called the top half of its own headline surplus and asked for it to be
erased. The removal ran, the discard rule saw it had cost more than it saved, and the poster before
it stood. Matching is now by runs of words rather than runs of characters, which needs no floor:
words have their own boundaries.
