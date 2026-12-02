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
that comes back is then measured against the file it was meant to be: a normalised cross-correlation
searched over scale and position, so the answer is about shape and ignores brightness. Above 0.9 the
shapes are the same; below 0.7 they plainly differ. Both the mark and the real file are saved at the
same size, because for a logo the eye is the judgement that counts and the number is the evidence.

**The words** (`POST /api/design/tasks/:id/probe/text`, 3 cents each). Draws a few plain posters from
copy that is hard in the ways a club's poster is hard — a date whose digits must all be right, a time
with a colon and an en dash, a place name with a comma and two proper nouns, an ampersand. Nothing
judges the result automatically: reading stylised display type is exactly what is not reliable enough
to settle this, so the posters are returned to be read and counted.

## What is reusable either way

The copywriter, the direction vocabulary, the brief, the brand kit and its logo variants, the job and
draft plumbing, and the checks that matter — are the words accurate, are the logos accurate — all
carry over. What this branch would drop is the measurement reader, the scene model, the HTML
renderer, the line-break lock, role assignment and the colour reading. That is a large deletion, but
it is the part that has caused the trouble.

And one finding applies to **both** branches: if 5.5's layer decomposition returns usable text
layers, it replaces Ideogram in the existing engine too, which is 9 cents of a 14-cent run.
