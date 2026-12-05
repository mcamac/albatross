# Albatross language journal

Albatross is a code-golf language we're designing together by writing Advent of Code solutions. The playground will be a self-hosted static Bun build.

## How we record changes

- Give the first runnable dialect the Git tag `lang-v0.1`. Increment the minor version when syntax or behavior changes, including changes that break earlier programs. Use a patch version for fixes that restore already documented behavior.
- For each language version, record the puzzle or use case, the decision, and a short program showing what changed. Keep earlier entries in order so the programs can serve as frames in a future timelapse. The corresponding tag identifies the implementation that ran each program.
- Record open questions as sketches until we agree on a design. Playground changes can use ordinary commits.

## 2026-12-05 · Before v0.1

The first question is how values move through a program. [Dusty Shed, 2026 Day 1](https://adventofcode.com/2026/day/1) gives us a small example. Rank the input IDs by frequency, keep three, and multiply them.

| Sketch | How values move |
| --- | --- |
| `input ints common 3 take product` | Each word reads from and writes to a shared stack. `take` consumes the count and the ranked list. |
| `input → ints → common → take(3) → product` | Each step receives the previous step's result. `take` gets the count as an explicit argument. |

The execution model and syntax are open.

### Functional fan-out

To find both the sum and length of a list, the preferred sketch is `l | (sum, len)`. Each branch receives the same `l`. The results come back in branch order, so `[2, 4, 9]` gives `(15, 3)` in this sketch.

The pipes, parentheses, and comma are pseudocode. How the next stage receives those results is open.

### Pipeline arity

A fan-out emits one separate value from each branch. The next stage receives those values as positional inputs in branch order. It must accept that number of inputs.

- `l | (sum, len) | div` sends `15` and `3` to a two-input division stage.
- `l | (sum, len) | len` is an arity error. The one-input stage receives two values.

How to collect several values into a single collection, how to combine piped and literal arguments, and how to express type signatures are open.

### Argument placement

With no `_` placeholders, the piped values fill the leading argument slots in order. Explicit arguments follow them. So `ranked | take(3)` calls `take(ranked, 3)`.

When a stage contains placeholders, they are the only slots filled from the pipe, in left-to-right order. The number of placeholders must match the number of piped values. Both `ranked | take(_, 3)` and `3 | take(ranked, _)` call `take(ranked, 3)`.
