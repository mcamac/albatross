# Albatross

Albatross is a pipeline language for code golf and Advent of Code. It has structural lists, maps, sets, and grids, lazy sequences, and arbitrary-precision integers. The browser playground has a formatter, standard-library autocomplete, and live value inspection. The same interpreter runs in Bun and in the browser.

## Language highlights

### Update nested data and pipe through it

Each shop has pairs of stock and reserved quantities. Reserve one more unit at the north shop, then compute the available stock at each shop. The `with` block returns an updated map, and `_` inside the update reads the current value at that path. A leading `|` defines a reusable pipeline.

```albatross
shops = {
  'north': {'items': [[3, 1], [8, 2]]},
  'south': {'items': [[5, 2], [2, 1]]}
}

updated = shops with {
  ['north']['items'][0][1] = _ + 1
}

available = | $([stock, reserved] -> stock - reserved) | sum

updated | toPairs
  | $((name, shop) -> (name, shop['items'] | available))
  | fromPairs
-- {"north": 7, "south": 4}
```

### Fan out, broadcast, and stop on demand

Fan-out runs multiple stages on the same input and passes their results as separate arguments.

```albatross
[9, 12, 15] | (sum, len) | /
-- 12.0
```

Dot operators broadcast through nested lists and grids, so a single comparison can build a mask.

```albatross
[[1, 3], [4, 2]] .>= 3
-- [[false, true], [true, false]]
```

Lazy sequences produce values as needed. `takeThrough` includes the first match and ends the traversal.

```albatross
1 | iterate(_ * 2) | takeThrough(_ >= 20) | collect
-- [1, 2, 4, 8, 16, 32]
```

![Albatross playground running the stock ledger example. The editor shows inline values, with the input and result alongside.](assets/playground-screenshot.jpg)

## Sample programs

These examples use fictional data and run in the playground.

### Reconcile a stock ledger

Parse stock movements, accumulate quantities by item, and sort the remaining stock. Paste the movements into the Input pane.

```text
cable 12
adapter 7
cable -4
adapter -7
battery 3
```

```albatross
moves = input | lines | $(split | ([item, delta] -> (item, int(delta))))
stock = moves | reduce({}, (counts, (item, delta) ->
  counts with {
    [item] = (_ ?? 0) + delta
  }
))
stock | toPairs | @((item, quantity) -> quantity > 0) | sort
```

The result is `[("battery", 3), ("cable", 8)]`.

### Plan a delivery route

Find the fastest route through a directed graph of travel times. The optional pipe reports the itinerary when a route exists.

```albatross
routes = {
  'Depot': [('Cafe', 5), ('Market', 8)],
  'Cafe': [('Market', 2), ('Library', 9)],
  'Market': [('Library', 3)]
}

plan = 'Depot' | shortestPath('Library', routes?[_] ?? [])
plan ?| ((minutes, stops) -> {
  'minutes': minutes,
  'route': stops | join(' → ')
})
```

The result is `{"minutes": 10, "route": "Depot → Cafe → Market → Library"}`.

## Quick start

Install [Bun](https://bun.sh/), then run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run dev
```

Open the [playground](http://127.0.0.1:3210/) to edit and run a program. The [language reference](http://127.0.0.1:3210/reference.html) covers the syntax and standard library. [LANGUAGE.md](LANGUAGE.md) records how the language evolved.

Run the included example in the terminal with:

```sh
bun run solve examples/dusty-shed.alb examples/dusty-shed.txt
```

Run `bun test` for the test suite. `bun run build` creates a static site in `dist/`. The playground and reference work on a static host. The authenticated Advent features use the local Bun server.

## Advent of Code

1. Sign in on [Advent of Code](https://adventofcode.com/). In your browser's developer tools, find the `session` cookie under storage for `https://adventofcode.com`.
2. Copy `.env.example` to `.env.local`. Set `AOC_SESSION` to the cookie's value and `AOC_CONTACT` to your email. Restart `bun run dev`.
3. Choose a year and day in the Advent workspace. The workspace looks for a sample in the puzzle text. Part 2 reuses Part 1’s sample when it has no new example input. Edit the sample or use **Use as sample** beside a code block to choose your own. **Real input** restores your account’s cached input for either part. Use **Fetch from AoC** when the day is new. **Run real** can fill the answer field. **Submit to AoC** sends the current answer for the selected part.

After a correct Part 1 submission, the workspace switches to Part 2 as soon as its statement loads. If the Part 2 editor is empty, opening it copies the saved Part 1 program. A correct Part 2 submission opens the next released day in the same year once its statement loads. Use **Refresh puzzle** if you unlocked Part 2 on the official site. Refresh checks are cached for a minute.

The [Progress page](http://127.0.0.1:3210/progress.html) shows a compact calendar for every year. It displays saved calendars first, then fetches missing years one at a time. Successful workspace submissions update the saved calendar. Use **Refresh all** to pick up stars earned on the official site.

The [Advent workspace](http://127.0.0.1:3210/advent.html) puts the puzzle beside the editor and runner. The server listens on loopback, keeps the session server-side, spaces out upstream requests, and sends the configured contact in its user agent. The browser stores drafts locally. Keep credentials in `.env.local` and account-specific downloads in `.aoc-cache/`. Both are ignored by Git. [Advent of Code automation guidance](https://www.reddit.com/r/adventofcode/wiki/faqs/automation/)

## Debugging

A manual run shows named values and intermediate stages below the editor. Enable **Live debug** to rerun 450 ms after an edit. For example, run this with `2 4 6` as sample input:

```albatross
ids = input | ints
total = ids | sum
total | div(2)
```

The editor shows compact values beside bindings, continued pipeline stages, and the final expression after a run. Hover over a name to inspect its value and definition, or over a built-in to see its signature. Use F12 or Cmd/Ctrl-click to jump to a definition and Alt+I to inspect the symbol at the cursor. A callback’s local values show the most recent observation.

Type a built-in’s name or press Ctrl+Space to open standard-library autocomplete. The selected suggestion shows its signature, description, and reference link. Use the arrow keys to browse and Enter to insert the name.

Use **Format** in the Program header or press Shift+Alt+F in the editor to format your draft. The formatter uses two-space indentation, breaks up long pipelines, and preserves comments and literals. Formatting is a single undoable edit.

**Bindings** shows `ids` and `total`. **Stages** shows the values that flow through the pipeline. Select a value's name to jump to its source line.

## License

Albatross is available under the [MIT License](LICENSE). The bundled fonts use the SIL Open Font License. [Geist](assets/geist-OFL.txt) and [Geist Mono](assets/geist-mono-OFL.txt).
