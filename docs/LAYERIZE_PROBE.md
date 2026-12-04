# Can Seedream's layerize replace Ideogram? The probe that would settle it

Branch: `seedream-layerize-probe`, off `seedream-native`. It exists so this question can be answered
without holding up the work on that branch, and so that spending on it is a deliberate act rather
than a side effect of something else.

## What is already answered, on paper

`docs/SEEDREAM_NATIVE.md` carries the research. The short of it: fal exposes
`bytedance/seedream/v5.5/layerize`, it bills **per picture returned — the base plate included** —
and it groups recognised text **by block, not by line**. A poster with a headline, a subhead, a
details stack and a call to action therefore needs a layer each, and the arithmetic, now also
asserted in the self-test, is:

| pictures back | fal bill | Ideogram |
|---|---|---|
| 2 (base + one layer) | $0.072 | $0.09 |
| 6 | $0.192 | $0.09 |
| 9 — what one published run of a real poster produced | $0.282 | $0.09 |
| 30 — the vendor's own default | $0.912 | $0.09 |

Ideogram's nine cents is flat however much type the poster carries. At our block count nothing on
any provider gets under it; BytePlus and Segmind, at about two cents an output, land near fifteen.
So the hoped-for saving is a doubling, and the premise that Ideogram was the expensive line has it
backwards: per block of type, flat billing is the cheap shape.

## What only spending can answer

**Is the plate clean?** This is the one that matters, and no document states it either way. Every
vendor page calls the base inpainted; one published hands-on run left a button's text baked into it,
and ByteDance's own guidance warns there is no guarantee every piece of text separates. For the
engine that is not a blemish — our words would be set over ghost letters, which is doubled text —
and the block that failed there was button-shaped, which is what a call to action is.

**What does the response actually contain?** The published schema is thin. `services/falService.ts`
reads it defensively, accepting boxes as arrays or as named corners, under `absolute` or at the top
level, and the probe returns the untouched response alongside the parsed layers so the real field
names can be seen rather than guessed.

**How far does a derived font size wobble?** There is no size field in the OCR. The engine needs
one. The only thing to derive it from is the height of each line's box, which moves with whichever
ascenders and descenders are in the words — so the probe reports `lineHeights` raw rather than
converting them, and how much they vary across lines set in the same type is itself the answer.

## Running it

```
POST /api/design/tasks/:id/posters/:ref/probe/layerize   { "maxImages": 6 }
```

`maxImages` is the cost dial, capped at 12 by the route and quoted at its ceiling in the response as
`ceiling` before anything is spent. Six is the default: enough layers for a poster's blocks of type
to come out separately, which is the condition under which "is the plate clean" is a fair question
at all. At two the model picks one element and the rest stays in the base, which would answer the
question falsely in our favour's opposite direction. **The ceiling at six is 19.2 cents** — an
earlier note in conversation said seven, which was the two-picture figure and the wrong one to
quote.

Billing is on pictures actually returned, so a sparse decomposition costs less than the ceiling.

## How the plate is judged

Not by eye, and not by pixel arithmetic — the logo check already taught us what that is worth here.
`services/textRead.ts` asks a model to **transcribe every line of text it can see** in the plate,
and the lines that come back are compared against the words the design set. A transcription is used
rather than a yes-or-no because "is there text here" invites a guess and leaves nothing to check,
while a list either matches our words or does not.

The control is the important part. The answer we are hoping for is "nothing found", and "nothing
found" is also exactly what a reader that cannot see returns. So the same reader is first shown the
original poster, where the words are known: if it cannot find them there, it has told us nothing
about the plate, and `plate.control.passed` comes back false so the clean verdict can be disbelieved.

`readText` is deliberately general. The surplus-text check the `seedream-native` branch needs — the
one that catches an invented "Resperuatly" or a duplicated club name — is the same operation against
a different expected list, so whichever branch survives, this is reusable.

## What a result would have to show to change the verdict

The money question is settled unless the decomposition is unusually sparse on our posters: a base
plus two or three pictures would put it at 9 to 12 cents, close enough to Ideogram that the other
qualities would decide. Anything above four and it is simply dearer.

Even at parity it would still need the plate to come back with **no** ghosts across repeated runs,
since one baked-in line is a broken poster rather than a blemish, and it would still cost us the
font-size field and the ability to hand over our own font files. The honest expectation is that this
probe closes the question rather than opens it.
