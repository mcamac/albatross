# Albatross language decision log

Albatross is a code-golf language we're designing together by writing Advent of Code solutions. The playground will be a self-hosted static Bun build.

## How we record changes

- Give the first runnable dialect the Git tag `lang-v0.1`. Increment the minor version when syntax or behavior changes, including changes that break earlier programs. Use a patch version for fixes that restore already documented behavior.
- For each language version, record the puzzle or use case, the decision, and a short program showing what changed. Keep earlier entries in order so the programs can serve as frames in a future timelapse. The corresponding tag identifies the implementation that ran each program.
- Append decisions and open questions in chronological order. When a decision changes, add an entry that says what it replaces and what prompted the change.
- Keep the log in the working tree between milestones. Commit and tag when we agree to mark a milestone.

## 2026-12-05 · Before v0.1

### Explored · Stack and pipeline sketches

We used [Dusty Shed, 2026 Day 1](https://adventofcode.com/2026/day/1) to compare two ways for values to move through a program. Rank the input IDs by frequency, keep three, and multiply them.

| Sketch | How values move |
| --- | --- |
| `input ints common 3 take product` | Each word reads from and writes to a shared stack. `take` consumes the count and the ranked list. |
| `input → ints → common → take(3) → product` | Each step receives the previous step's result. `take` gets the count as an explicit argument. |

### Agreed · Functional fan-out

To find both the sum and length of a list, the preferred sketch is `l | (sum, len)`. Each branch receives the same `l`. The results come back in branch order, so `[2, 4, 9]` gives `(15, 3)` in this sketch.

The pipes, parentheses, and comma are pseudocode.

### Agreed · Pipeline arity

A fan-out emits one separate value from each branch. The next stage receives those values as positional inputs in branch order. It must accept that number of inputs.

- `l | (sum, len) | div` sends `15` and `3` to a two-input division stage.
- `l | (sum, len) | len` is an arity error. The one-input stage receives two values.

### Agreed · Argument placement

With no `_` placeholders, the piped values fill the leading argument slots in order. Explicit arguments follow them. So `ranked | take(3)` calls `take(ranked, 3)`.

When a stage contains placeholders, they are the only slots filled from the pipe, in left-to-right order. The number of placeholders must match the number of piped values. Both `ranked | take(_, 3)` and `3 | take(ranked, _)` call `take(ranked, 3)`.

### Open · Starting the pipe

Should `ints | common | take(3) | product` receive the puzzle input automatically, or should the program request it with `input | ints | common | take(3) | product`? An explicit starting value would also let us test a small expression such as `15 | div(3)`.

### Agreed · Explicit puzzle input

The `input` stage explicitly supplies the puzzle text. For a command-line program, the first argument to the Albatross program points to the input file, so it is `argv[1]` when `argv[0]` names the program. In the playground, `input` reads the puzzle input box.

### Open · Text scanning in 2023 Day 1

We paused the runnable draft to design against Advent of Code 2023 Days 1–5 in order. [Day 1](https://adventofcode.com/2023/day/1) starts with individual digits. In part two, spelled-out digits may overlap. A spelling scanner that consumes `one` in `oneight` misses `eight`. What should a general text scanner do by default?

### Agreed · Scan for overlapping matches in Day 1

The Day 1 scan considers matches at every starting position, even inside a previous match. `oneight` can therefore match `one` at offset 0 and `eight` at offset 2. The default for general-purpose matching and the scan's result format are still open.

### Agreed · Uneven rows are ordinary lists

Lists of lists can contain rows of different lengths. In the proposed shape-based application model, `sum` consumes a list of integers, so `[[1, 2, 3], [1, 8]] | sum` gives `[6, 9]`, one sum per row.

### Open · Explicit mapping with `$`

Try `$f` as a stage that applies `f` to each item in the outer list. For `rows = [[1, 2, 3], [1, 8]]`, `rows | first` would give the first row, and `rows | $first` would give `[1, 1]`. Can `$` also apply an entire parenthesized pipeline per item, as in `rows | $(first | inc)`?

### Sketch · Filtering digits in Day 1

`chars | @isdigit` splits a line into characters and filters them. `isdigit` has signature `Char → Bool`. `@` takes a function and a list and keeps the original elements for which the function returns a truthy value. The sketch for converting those characters to integers is pending.

### Agreed · Filters accept integer predicates

`[0, 1, 2] | @id` gives `[1, 2]`, where `id` returns its input. Zero counts as false and the positive integers in this example count as true.

### Agreed · Text truthiness depends on emptiness

The empty string is false. All nonempty strings are true, so `["", "0", "no"] | @id` gives `["0", "no"]`.

### Sketch · Convert each digit to an integer

`chars | @isdigit | $int` extracts the digits on one line. On `a12b3`, `@isdigit` keeps the three original digit characters, and `$int` converts each one, giving `[1, 2, 3]`. A zero digit survives because the filter checks whether its character is a digit before conversion.

### Sketch · Collect branch results into a list

`[1, 2, 3] | [first, last] | $str | concat` uses `[first, last]` to apply both stages to the same input and return their results as a single list. The earlier `(first, last)` form emits two separate values. `[7] | [first, last]` produces `[7, 7]`, so the same sketch handles single-digit lines. How the pipeline turns the concatenated text into a number for the final sum is open.

### Sketch · Parse the calibration number

`[1, 2, 3] | [first, last] | $str | concat | int` joins the selected digits into the text `"13"` and parses it as the integer `13`. Starting with integer digits makes the pipeline useful for scanners that emit integers. The Part 1 extractor currently parses the digit characters before this stage.

### Agreed · Keep Part 1 digits as characters until the final parse

`chars | @isdigit | [first, last] | concat | int` replaces the earlier Part 1 sketch that parsed each digit and converted the selected digits back to text. The pipeline requires `concat` to take a list of characters and return text. On `a12b3` it produces `13`, and on `treb7uchet` it produces `77`.

### Sketch · Map a pipeline over the input lines

```text
input | lines | $(chars | @isdigit | [first, last] | concat | int) | sum
```

The parentheses give `$` a whole pipeline to apply to each line. `sum` runs once on the resulting list. For `a12b3` and `treb7uchet`, the mapped results are `[13, 77]` and the total is `90`.

### Sketch · Name the digit words

`digit_strings <- ['one', 'two', 'three', ...]` names the list of words for Day 1 Part 2. Whether `<-` can replace an existing binding is open.

### Provisional · Reassignment updates the binding

A second `<-` to the same name updates the existing binding. In the sketch `n <- 1`, followed by a function that reads `n`, then `n <- 2`, a later call to that function reads `2`. The function syntax is pseudocode. Revisit mutation once more puzzles exercise variables.

### Sketch · Scan by index

`line | indices | $(i -> matchdigit(line, i)) | @id | [first, last]` visits each starting position on the original line. `indices` can build an ordinary list of offsets for this puzzle. The mapper retains access to `line` and hands one offset at a time to `matchdigit`. The matcher needs to distinguish a miss from an actual zero digit so that `@id` keeps zeros.

### Agreed · Represent a missing match with `None`

`None` represents a miss. The current sketch gives `matchdigit` a result of `Int | None`, so a literal zero can return the integer `0`. Since `@id` drops `0`, this pipeline needs to filter for presence. The syntax of that predicate and the truthiness of `None` are open.

### Sketch · Filter for presence

`[None, 0, None, 8] | @!isNone` gives `[0, 8]`. The sketch reads as `@(!isNone)`: `!` builds the opposite predicate, and `@` applies it to keep values that are present. The exact syntax is provisional.

### Provisional · Slices clip at the sequence bounds

Use Python-style half-open slices. The start is included, the end is excluded, and an end beyond the sequence length is clipped. `"oneight"[4:9]` gives `"ght"`. Comparing the result to `"eight"` gives false.

### Sketch · Choose a branch with a ternary

`isdigit(l[i]) ? int(l[i]) : (...)` uses a ternary to choose between a literal digit and a word search. Evaluate the condition first and then only the selected branch. The false branch can return `None` when the word search misses.

### Agreed · Ternary binds tighter than the pipe

In `(l[i] | isdigit) ? int(l[i]) : None | str`, `str` receives the result of the whole ternary. Parenthesize a pipe inside the condition or a branch to keep it there, as in `(l[i] | isdigit)` or `: (None | str)`.

### Agreed · Pipe binds tighter than ternary

This replaces the preceding precedence decision. A condition or branch can contain a pipe without parentheses. `p ? a : b | f` means `p ? a : (b | f)`. Use `(p ? a : b) | f` when the stage should run on the result of either branch.

### Sketch · Enumerate a list with `#`

`#digits` pairs each word with its index. A filter can then inspect the word while keeping its index in the result. How a filter callback binds the two fields of an enumerated item is open.

### Agreed · A pair pattern binds one argument

`((j, ds) -> …)` takes one pair and binds both fields. `(l, i -> …)` takes two separate arguments. A filter callback gets one list item, so `@((j, ds) -> …)` explicitly unpacks each enumerated pair at the parameter.

### Agreed · `first` returns `None` on an empty list

After filtering candidates, `first` returns the first surviving item or `None` if the list is empty. On an enumerated list, the surviving item is still an index–value pair.

### Agreed · Optional stages compose with `?|`

`first` returns `None` for an empty list or `Some(item)` for a nonempty list. This distinguishes an empty list from one whose first item is `None`. `?|` skips the next stage on `None`. On `Some(item)`, it passes `item` to the stage and forwards an option result as-is. For example, `[[8]] | first ?| first` returns `Some(8)`. How `?|` handles a stage that returns a plain value is open.

### Provisional · Use plain values and `None`

This replaces the wrapped `Some` rule above for the first version. `first` returns the item directly when present, so `[] | first` and `[None] | first` both return `None`. `?|` skips the next stage and returns `None` only when its input is `None`. Otherwise it runs the stage and returns its ordinary result. For example, `[[8]] | first ?| first` gives `8`, and `0 ?| str` gives `"0"`. Revisit wrappers if a puzzle needs to distinguish a missing item from a present `None`.

### Provisional · Apply functions by position with `^`

`["3", "blue"] | ^[int, id]` applies one function to each corresponding item and returns `[3, "blue"]`. The input list and function list must have the same length. For example, `["3", "blue", "extra"] | ^[int, id]` raises an error.

### Agreed · `$` maps a call or a grouped pipeline

`$split(', ')` maps the call with its delimiter argument over a list. `$(split(' ') | rev | ^[id, int])` maps the whole grouped pipeline over a list. In both forms, the current item supplies the pipeline input. `$(split(', '))` is the grouped spelling of the same single-stage map as `$split(', ')`.

### Sketch · Index grid cells by row and column

`g[row, col]` uses zero-based coordinates in row-first order. `g[1, 3]` reads the second row and fourth column. Bounds behavior for individual cells is open.

### Agreed · A grid index can be one list

`g | get([1, 3])` reads one cell, the same cell as `g[1, 3]`. The list occupies one argument slot and represents a single index with one component per dimension. A computed index can flow into `get` as a value.

### Provisional · Negative indices count from the end

Each negative index component counts backward along its dimension. `g[-1, 0]` reads the first cell in the last row. Grid algorithms that generate neighbor indices need to distinguish coordinates outside the grid from intentional indexing from the end.

### Provisional · A separate lookup for grid bounds

The regular lookup counts negative components from the end. A separate lookup treats indices as positions in the grid and returns `None` for an off-grid position. For example, `[-1, 0]` intentionally reads the bottom-left cell with the regular lookup and returns `None` with the non-wrapping lookup. The non-wrapping lookup's name and call syntax are open.

### Agreed · Name the grid lookup `cell`

`g | cell(pos)` reads the cell at a grid index and returns `None` when `pos` falls outside the grid. For example, `g | cell([-1, 0])` returns `None`.

### Provisional · Collection updates return a new value

Replacing an item yields an updated list. In the sketch `acc | set(-1, updated_run)`, `set` returns a list with the final entry replaced, and other bindings to the original list still see its original contents. A reducer returns this new list as its next accumulator. `<-` can still update a variable binding.

### Provisional · `^` also applies one function across aligned lists

`[1, 2] | ^+([0, 1])` calls `+` on corresponding items and gives `[1, 3]`. As with `^[int, id]`, the aligned lists must have equal lengths. `[1, 2] | ^+([10])` raises an error. Pairing a list with a scalar is open.

### Agreed · Range endpoints are exclusive

`[b..d]` starts at `b` and excludes `d`, matching slice boundaries. The range `[0..3]` gives `[0, 1, 2]`.

### Agreed · Find all matching indices

`findIndices` returns the indices of all matches in input order. It accepts a predicate or a value to match by equality. For example, `"a**b" | findIndices('*')` gives `[1, 2]`.

### Provisional · Reduce without a seed with `&`

`&f` starts with the first item and combines it with each remaining item in order. A one-item list returns its item directly. An empty list returns `None` because there is no first item. In Day 4, the two parsed number lists can flow through `&intersection` to find the shared values.

### Provisional · `groups` keeps a short final group

`groups(n)` splits a list into consecutive, non-overlapping groups of up to `n` items. `[10, 3, 20] | groups(2)` gives `[[10, 3], [20]]`. A caller that requires exact pairs can enforce that shape when unpacking a group.

### Proposed · Shorten patterns from the 2023 Days 1–5 sketches

- `find(predicate)` replaces `@predicate | first`, returning the first match in input order or `None`. It can stop once it finds a match.
- `??` supplies a fallback only for `None`. In Day 5, a translated location of `0` must survive `?? x`. Precedence and fallback evaluation are open.
- `flatMap(f)` replaces `$f | flatten` where each input yields a list. It removes one level, such as Day 3's grouping by row or Day 5's grouping by source interval.
- An expression such as `@(lo < _ < hi)` could stand for `@(c -> lo < c < hi)`. The scope of implicit functions and their interaction with call-slot placeholders such as `cell(g, _)` are open.
- Spread in list literals, as in `[lo, ...inside, hi]`, would assemble a list from individual values and another list. It complements the proposed rest pattern `[[seed_line], ...blocks]`.

### Agreed · `_` is an alias for `_1`

`_1`, `_2`, and so on refer to distinct incoming arguments by position. Every bare `_` refers to `_1`, including inside a call. This replaces the earlier rule that repeated `_` slots consume successive inputs. `cell(g, _)` still places the first incoming argument after `g`. After `(sum, len)`, `div(_1, _2)` explicitly uses both outputs, while `div(_, _)` refers to the first one twice. A stage without placeholders still gets its incoming arguments in the leading slots. How the shorthand handles unused argument positions is open.

### Provisional · The highest placeholder sets arity

A placeholder shorthand takes exactly as many arguments as its highest placeholder index. Unused earlier positions are allowed. After `(sum, len)` emits two values, `str(_2)` takes both and uses the length, while `str(_1)` raises an arity error. Use an explicit two-argument lambda such as `(total, n -> str(total))` to discard a trailing argument. Repeating one placeholder, as in `@(lo < _ < hi)`, leaves the shorthand unary.

### Agreed · `^` broadcasts a scalar across a list

With a list and a scalar as the operands of a binary `^` operation, reuse the scalar at every position in its original argument slot. `[11, 13] | ^+(39)` gives `[50, 52]`, which shifts both endpoints of a Day 5 interval. Two lists still need equal lengths. `[11, 13] | ^+([39])` raises a length error.

### Agreed · Placeholders are local to each pipe stage

A pipe starts a new placeholder scope for its next stage, including inside a grouped map. In `$(_ | first | cell(g, _))`, the final `_` is the output of `first`. Within one expression, ordinary nested calls share the stage's placeholders. In `$(^+(_, applyMap(_[0], rules) - _[0]))`, all three `_` references denote the same interval. Use a named parameter to refer to an earlier value across stages.

### Agreed · `$` can map a collecting fan-out directly

`$[first, &+]` is the short form of `$([first, &+])`. Each branch receives the same item, and the branch results are packed into one list. On `[[10, 3], [20, 2]]`, the map returns `[[10, 13], [20, 22]]`.

### Agreed · `prefix(f)` returns the running accumulator values

The stdlib function `prefix(f)` uses the first item as its initial accumulator and includes it in its output, then combines each later item from left to right and keeps each new accumulator. `[10, 3, 2] | prefix(+)` gives `[10, 13, 15]`. An empty input produces an empty list. Day 5 can use `seeds | groups(2) | $prefix(+)` to turn start–length pairs into start–end intervals.

### Agreed · Half-open intervals are first-class values

An interval stores its start and exclusive end, independently of how many integers it covers. The provisional spelling is `10..<14`. The operator sketches are `11 in r` for membership, `r + 39` to shift both bounds, and `r | splitAt([11, 13])` to split at interior points. How intervals interact with list operations such as `$` is open.

### Agreed · `$` can map directly over an interval

When `$` receives an interval, it visits each integer from its start up to its exclusive end and returns the list of results. `(10..<14) | $str` gives `["10", "11", "12", "13"]`. When `$` receives a list of intervals, each whole interval is an item passed to the mapped stage.

### Agreed · `zip` requires equal-length lists

`zip(List<A>, List<B>) → List<(A, B)>` pairs items in order. `[7, 15] | zip([9, 40])` gives `[(7, 9), (15, 40)]`. Two lists of different lengths raise an error, as they do with `^`.

### Proposed · Binary-search an interval with `firstTrue`

`firstTrue(Interval, Int → Bool) → Int | None` returns the first integer where the predicate is true. The predicate must switch from false to true at most once as the integer increases. An empty interval or a predicate that stays false gives `None`. In 2023 Day 6, search only through the midpoint, where race distance is increasing, then use symmetry to count the winners.

### Provisional · `switch` selects a branch by whole-value equality

`switch counts { [5] -> 7 … else -> 1 }` evaluates its subject once, checks cases in order, and returns the value of the first matching branch or `else`. Only the selected branch runs. The Day 7 classifier compares whole count lists. Pattern cases and the behavior of a switch without `else` are open.

### Provisional · Compare lists and tuples lexicographically

Compare corresponding fields from left to right. The first differing field decides the order. This lets the 2023 Day 7 sort key be `(hand_type, card_values)`, where the second field is the list of numeric card ranks in the original hand order. Rules for comparing fields of different types and equal prefixes of different lengths are open.

### Agreed · `repeat` cycles through the items of a sequence

`['L', 'R'] | repeat` produces `L, R, L, R, …` on demand. A downstream stage such as `takeWhile` can stop requesting items. Day 8 uses this to repeat the direction sequence throughout a graph walk.

### Provisional · A seeded prefix emits the initial state

`items | prefix(seed, step)` emits `seed` first and then calls `step(state, item)` for each further output. With lazy input, downstream stages request these states one at a time. `takeWhile` stops at the first failed predicate and excludes that item. Counting the states before `ZZZ` gives the number of moves needed to reach it, including when the very first move arrives there.

### Proposed · Search and iteration helpers from Day 8

- `findIndex` returns the zero-based index of the first matching item. It accepts the predicate and equality-value forms of `findIndices`, can stop at the first hit in a stream, and returns `None` if a finite input ends without a match.
- `x in xs` tests whole-value membership when `xs` is a list, extending the interval membership sketch.
- For a positive divisor, `%` would always return a nonnegative remainder. For example, `-1 % 6` gives `5`.
- `iterate(seed, step)` would produce a lazy stream starting with `seed` and calling `step(state)` for each subsequent state. Day 8's state can include the instruction index so the transition reads its own direction.
- An eventually periodic set could store finite hits before a cutoff and a period with several residues after it. Intersecting these sets and asking for `first` would express the synchronization in Day 8 Part 2. The public representation and operators are open.

### Proposed · Compute adjacent differences with `diffs`

`diffs(List<Int>) → List<Int>` subtracts each item from its successor in input order. `[4, 7, 13, 22] | diffs` gives `[3, 6, 9]`. A list with fewer than two items gives an empty list.

### Agreed · `all` is true on empty input

The predicate form of `all` checks each item and gives `true` when no item fails. `[] | all(==(0))` therefore gives `true`. In this sketch, `==(0)` is a predicate stage whose first argument comes from each list item.

### Proposed · Search and visit neighbors on a grid

An explicit `Grid<Char>` view, sketched as `input | grid`, lets a cell search return a `[row, col]` index. The search name is open between a grid overload of `findIndex` and a separate `findCell`.

`neighbors(grid, pos, offsets)` would return the in-bounds indices reached from `pos` by the provided offsets. Day 3 can supply eight directions and Day 10 can supply the openings of a pipe. The caller decides which returned neighbors connect.

Named fields for cycle results are deferred.

### Agreed · Set difference keeps items unique to the left set

`difference(Set<T>, Set<T>) → Set<T>` keeps items from the first set that are absent from the second. In Day 10, `frontier | flatMap(neighbors) | toSet | difference(seen)` turns neighboring cells into a set and removes visited cells. Coordinate lists compare by value for this use. Set iteration order is open.

### Proposed · Grouped callbacks and lazy traversal

- Callback arguments could accept grouped pipelines. `takeWhile((first | !isEmpty))` tests whether a state’s frontier is nonempty without unpacking the whole state.
- `unfold(seed, step)` would emit an output and carry a new state on each call to `step`. The step returns `(output, next_state)` or `None` to stop.
- `bfs(seed, neighbors)` would lazily emit each reachable value once in breadth-first order, including the seed. Day 10 can filter that stream to count outside tile centers. The ordering of tied discoveries is open.

### Agreed · `Seq<T>` represents a sequence of items

`Seq<T>` can be finite or unbounded and can produce items on demand. `repeat`, seeded `prefix`, and the proposed `iterate` and `bfs` can return sequences. The proposed library rule lets `$`, `@`, `flatMap`, and `takeWhile` preserve laziness, `collect` build a `List<T>`, and `sum` and `len` consume finite sequences. Whether consuming a sequence advances a shared cursor or starts a fresh traversal is open.

### Agreed · A sequence starts over for each consumer

Each traversal of a `Seq<T>` starts at the beginning with its own cursor. If `s <- [1, 2] | repeat`, then two separate evaluations of `s | take(3) | collect` both give `[1, 2, 1]`. Restarting can recompute values. The effect of reassigning a binding captured by a lazy stage is open.

### Agreed · Lazy stages read captured bindings when they run

Restarting a sequence resets its cursor. Its callbacks follow the ordinary binding rule and read captured values when evaluated. With `offset <- 10` and `s <- [1, 2] | repeat | $(_ + offset)`, the first two values are `[11, 12]`. After `offset <- 20`, a fresh traversal gives `[21, 22]`. A function that builds the sequence can capture its own parameter to retain the value it received at construction.

### Provisional · Lists and tuples are distinct under structural equality

Lists compare to lists and tuples compare to tuples by corresponding contents. A set containing `[1, 3]` finds another `[1, 3]` by value. The tuple `(1, 3)` is a different key even though its fields have the same values. This matches the distinction between list and tuple patterns.

### Provisional · Local bindings use `let … <- … in …`

`let name <- value in body` evaluates `value` once, binds `name` for `body`, and returns the result of `body`. It uses the same arrow as a top-level binding and can fit inside a pipeline stage on one line.

```albatross
neighbors | $(pos -> let c <- cell(g, pos) in isNone(c) ? false : !(isdigit(c) or c == '.')) | any
```

The first top-level `in` after `<-` ends the value expression. Parenthesize a membership test at that level, as in `let found <- (x in xs) in found`. Membership in the body needs no extra parentheses. Reassignment of locals is open.

### Agreed · `count` accepts a predicate or a value

`items | count(predicate)` counts items that pass the predicate. `items | count(value)` counts items equal to the value, using the same shorthand as `findIndices`. For example, `row | count(isdigit)` counts digits, and `row | count('#')` counts occurrences of `'#'`. Both forms tally in one pass without building a list of matches.

### Agreed · `filterMap` drops `None` from mapped results

`items | filterMap(f)` applies `f` once to each item and yields the results other than `None` in input order. Day 1 can use `line | indices | filterMap(i -> matchdigit(line, i))` to keep matched digits, including `0`, in one pass. It preserves laziness on `Seq<T>`.

### Proposed · `$?` is the short form of `filterMap`

`items | $?f` applies the same rule as `items | filterMap(f)`. The `?` follows `$` because the `None` check happens after mapping. For example, `[None, 0] | $?(x -> isNone(x) ? 7 : x)` yields `[7, 0]`. The short form is wanted, and the spelling is open.

### Agreed · `$@` is the short form of `filterMap`

`items | $@f` is shorthand for `items | filterMap(f)` and has the same result as `items | $f | @!isNone`. The filter always checks the mapped result for `None`. This supersedes the `$?` proposal. Day 1 can use `line | indices | $@(i -> matchdigit(line, i))`.

### Provisional · `transpose` accepts string rows directly

`transpose` can read the characters of a list of strings as rows. Day 11 can find all-dot columns with `grid | transpose | findIndices(line -> line | all(==('.')))`. Rows of different lengths raise an error, consistent with `zip`. For example, `['..', '#'] | transpose` raises an error.

### Agreed · Grid construction, lookup, and search

This settles the Day 10 grid search naming question and the Day 11 transpose sketch. A grid coordinate is a two-element list `[row, col]`, with both components zero-based.

| Helper | Contract |
| --- | --- |
| `grid` | Convert equal-length list rows or string rows to a `Grid<T>`. String rows give a `Grid<Char>`. `text \| grid` is shorthand for `text \| lines \| grid`. Unequal row lengths raise an error. |
| `findIndex(test)` | Return the first matching index, or `None` if the input ends without a match. Lists, text, and sequences return an integer index. A grid searches individual cells and returns a coordinate. The search stops at the first match. |
| `findIndices(test)` | Return a list of all matching indices in input order, or `[]` when there are no matches. Lists and text return integer indices. A grid searches individual cells and returns coordinates. Grid searches visit each row left to right, starting at the top. |
| `g[row, col]`, `g \| get([row, col])` | Read the indexed cell. Negative components count from the end of their respective axes. An index still out of bounds after that adjustment raises an error. |
| `g \| cell([row, col])` | Read the cell at a literal grid position. Any negative or off-grid component gives `None`. |
| `g \| neighbors(pos, offsets)` | Add each provided `[drow, dcol]` to `pos` and keep the in-bounds coordinates in offset order. |
| `transpose` | Swap rows and columns of equal-length list rows or string rows. Return a list of columns, each a list. Unequal row lengths raise an error. |

Both search helpers accept a predicate or a value to match by equality. The predicate receives the item or cell value. For example, `["#.#", ".#."] | grid | findIndices('#')` gives `[[0, 0], [0, 2], [1, 1]]`, and `findIndex('#')` on the same grid gives `[0, 0]`. Day 11 can find the expanded galaxy positions with `expanded | grid | findIndices('#')`.

### Agreed · Standard library contracts from the earlier puzzles

Use these contracts and the grid entry above when writing new sketches. The older entries show how we arrived at them. In a call written as `items | helper(arg)`, the collection is the first argument and `arg` is the second.

#### Text and parsing

| Helper | Contract |
| --- | --- |
| `input`, `lines`, `sections` | `input` gives the puzzle text. `lines` returns the lines in order, preserving interior blank lines. A final line terminator ends the last line. `sections` returns nonempty blocks of lines, separated by one or more blank lines. |
| `split`, `split(separator)` | Bare `split` splits on runs of whitespace and skips empty fields. A supplied string or regex is the separator, and empty fields are preserved. |
| `chars`, `concat` | `chars` turns text into a list of characters. `concat` joins characters or text fragments in order with no separator. An empty list joins to empty text. |
| `isdigit`, `int`, `ints`, `str` | `isdigit` tests for a decimal character from `'0'` to `'9'`. `int` parses one whole signed decimal token and raises an error on invalid input. `ints` extracts signed decimal integers from text. `str` renders an integer as decimal text. |
| `scan(pattern)` | Return `(matched_text, (start, end))` pairs in left-to-right order. Spans are half-open and use the same offsets as `chars` and indexing. Matches are non-overlapping by default. An empty match advances the search to the next position. Day 1's overlapping digit-word search still visits every starting position explicitly. |

#### Collection access and transforms

| Helper | Contract |
| --- | --- |
| `id`, `isNone`, `isEmpty` | `id` returns its argument. `isNone` tests for the missing value. `isEmpty` tests whether text or a collection has zero items. |
| `first`, `last` | Return the first or last item, with `None` for empty input. `last` needs an input that ends. |
| `len`, `indices`, `#items` | `len` counts items. `indices` returns the zero-based indices of a list or text. `#items` pairs each index with its item, or each map key with its value. |
| `rev`, `set(index, value)` | `rev` reverses a list. `set` returns a list with the indicated item replaced, without mutating the original. Negative indices count from the end and other out-of-bounds indices raise an error. |
| `take(n)`, `drop(n)`, `takeWhile(predicate)` | Keep or skip up to `n` items at the start. `n` must be nonnegative. `takeWhile` keeps the initial run that passes the predicate and excludes the first failure. |
| `zip(other)`, `groups(n)`, `windows(n)` | `zip` pairs corresponding items and errors on unequal lengths. `groups` emits consecutive chunks and keeps the short final chunk. `windows` emits complete overlapping windows with a stride of one. Chunk and window sizes must be positive. |
| `flatten`, `flatMap(f)`, `filterMap(f)` | `flatten` removes one list layer. `flatMap` emits the items of each list returned by `f`, in order. `filterMap` emits each result of `f` other than `None`. `$@f` is the shorthand for `filterMap(f)`. |
| `find(predicate)`, `count(test)`, `all`, `any` | `find` returns the first passing item or `None`. `count` counts passing items or matches by equality when given a value. `all` and `any` test items directly or accept a predicate. They stop as soon as the result is known. On empty input they give `true` and `false`, respectively. |
| `toSet`, `intersection(other)`, `difference(other)` | `toSet` deduplicates by structural equality. Set intersection keeps shared values. Set difference keeps left-side values absent from the right. For two lists, `intersection` returns distinct shared values in their first-occurrence order on the left. |
| `fromPairs`, `get(key, fallback)` | Build a map from two-item entries. Duplicate keys raise an error. `get` uses the fallback only when a key is absent. A present `None` is returned as-is. |
| `sortBy(key)`, `counter`, `common` | `sortBy` sorts ascending by key, keeping input order on ties. List and tuple keys compare lexicographically within their respective types, with a shorter equal prefix first. `counter` emits `(count, value)` pairs sorted by descending count, then ascending value. `common` emits only values and breaks frequency ties by first appearance, as in the prototype. |

#### Reductions, sequences, and intervals

| Helper | Contract |
| --- | --- |
| `sum`, `product`, `min`, `max` | Return the sum, product, least item, or greatest item. Their results on empty input are `0`, `1`, `None`, and `None`, respectively. |
| `reduce(seed, step)`, `&step` | Fold left to right with callback arguments `(state, item)`. `reduce` returns the seed on empty input. `&step` uses the first item as the seed and gives `None` on empty input. |
| `prefix(step)`, `prefix(seed, step)` | Emit each state of the corresponding left fold, including the initial state. The unseeded form on empty input emits nothing. The seeded form on empty input emits the seed alone. |
| `repeat`, `iterate(seed, step)`, `unfold(seed, step)` | Return a lazy sequence. `repeat` cycles its input and stays empty on empty input. `iterate` emits its seed, then successive applications of `step`. `unfold` calls `step(state)` for `(output, next_state)` and stops on `None`. |
| `bfs(seed, neighbors)` | Lazily visit the seed and all reachable values once by structural equality. Visit in breadth-first order, using the callback's order for neighbors discovered from the same value. |
| `collect`, `diffs` | `collect` materializes a finite sequence as a list. `diffs` returns successive differences `items[i+1] - items[i]`. Lists of length zero or one give `[]`. |
| `bounds`, `splitAt(points)`, `firstTrue(predicate)` | `bounds` returns `[start, end]` for a half-open interval. `splitAt` cuts at distinct interior points and returns the pieces in ascending order. `firstTrue` binary-searches for the first passing integer or gives `None`. Its predicate must be false on an initial run and true on the rest, with either run allowed to be empty. |
| `div(b)`, `gcd(b)`, `lcm(b)` | `div` truncates integer division toward zero and errors on division by zero. `gcd` and `lcm` return nonnegative integers. `gcd(0, 0)` is `0`, and `lcm` is `0` when either input is zero. |

On `Seq<T>`, `$`, `@`, `take`, `drop`, `takeWhile`, `prefix`, `flatMap`, and `filterMap` preserve laziness. `first`, `find`, `findIndex`, `all`, and `any` can stop early. `len`, `count`, `last`, and the whole-input reductions need the traversal to end.

The spelling for overlapping regex scans, typed regex captures, and the representation of eventually periodic sets remain open.

### Agreed · `pairs` and elementwise subtraction for Day 11

`pairs(List<T>) → Seq<(T, T)>` lazily emits `(items[i], items[j])` for every `i < j`, in increasing `i` order and then increasing `j` order. Equal values at different positions still form a pair. Lists shorter than two items yield an empty sequence.

`a .- b` and `a | .-(b)` both subtract elementwise. Two list operands must have equal lengths. A scalar broadcasts across the list in its original operand slot. The infix form binds more tightly than the pipe. For example, `[1, 4] .- [3, 1]` gives `[-2, 3]`.

```albatross
galaxies | pairs | $((a, b) -> a .- b | $abs | sum) | sum
```

### Agreed · A one-arm ternary yields `None` when false

`test ? value` is shorthand for `test ? value : None`. It evaluates `value` only when `test` passes and follows the full ternary's precedence. For example, `[-1, 0, 3] | $@(x -> x >= 0 ? x)` gives `[0, 3]`. Day 12 can write each state transition as `condition ? next_state` and filter out `None` before advancing. Parsing nested one-arm and full ternaries together is open.

### Provisional · `list * n` repeats a whole list

`items * n` concatenates `n` copies of the list in order. `[1, 3] * 3` gives `[1, 3, 1, 3, 1, 3]`. A count of zero yields `[]`, and a negative count raises an error, like a negative count for `take`. Day 12 uses `runs * 5` to unfold the run lengths.

### Agreed · `??` evaluates its fallback only for `None`

`value ?? fallback` evaluates `value` once. If it yields `None`, evaluate and return `fallback`. Otherwise return the value directly, so `0 ?? fallback()` gives `0` without calling `fallback`. Day 13 can use `(mirror(rows) ?| (_ * 100)) ?? mirror(rows | transpose)` to search columns only when the row search misses. Operator precedence remains open.

### Provisional · `~f` spreads a tuple or list into one call

`~f` adapts `f` to take one tuple or list. It calls `f` once with the outer items as positional arguments in order. Nested items still occupy one slot each. The usual arity check applies after spreading. For example, `[10, 2] | ~div` gives `5` and `[10] | ~div` raises an arity error. Day 13 can count mismatched cells with `zip(a, b) | count(~!=)` when `a` and `b` are equal-length lists.

### Agreed · `set` updates a grid cell by coordinate

`g | set((row, col), value)` returns a new grid with the cell replaced. Grid `get` and `set` both accept a two-element tuple or list as the coordinate, so the lists returned by `findIndices` can be passed directly. Both use regular indexing rules: negative components count from the end of their axis, and out-of-bounds indices raise an error. Day 14 can move a rock with `g | set((r, c), '.') | set((dest, c), 'O')`.

### Agreed · Grids iterate by row

A `Grid<T>` iterates from top to bottom, yielding each row as a `List<T>`. `len(g)` returns the number of rows, and `#g` yields `(row_index, row)` pairs. The grid overloads of `findIndex` and `findIndices` search individual cells and return coordinates. Day 14 can compute the north load with `#tilted | $((i, row) -> count(row, 'O') * (len(tilted) - i)) | sum`.

### Agreed · `.*` multiplies elementwise

`a .* b` and `a | .*(b)` follow the same broadcasting rules as `.-` and multiply corresponding items. Equal-length lists align by position, and a scalar broadcasts across a list. In Day 14, `tilted | $count('O') | .*([1..(len(tilted) + 1)] | rev) | sum` takes the dot product of the row counts and their weights.

### Agreed · Dot replaces caret for broadcasting

`.` is the broadcast prefix. This supersedes the earlier caret spellings and extends the `.-` and `.*` examples to the rest of the broadcast forms. `^` remains the exponentiation operator.

| Current form | Example |
| --- | --- |
| `.[f, g]` applies a function per position | `["3", "blue"] \| .[int, id]` gives `[3, "blue"]`. |
| `.f` applies a function elementwise across operands | `[11, 13] \| .+(39)` gives `[50, 52]`. |
| `a .op b` is the infix form for binary operators | `[1, 2] .!= [1, 3]` gives `[false, true]`, as does `[1, 2] \| .!=([1, 3])`. |

Two lists must have equal lengths. A scalar broadcasts in its original argument slot. A list of functions must have one function per input item.

### Agreed · `set` inserts or replaces a map entry

`map | set(key, value)` returns a new map. It inserts the key when absent and replaces the value when present, using the map's usual key equality. The original map remains available to other bindings. Day 14 can record a grid's first spin index with `seen | set(key, i)`.

### Agreed · `iterateN` applies a step a fixed number of times

`iterateN(seed: S, n: Int, step: S → S) → S` calls `step` exactly `n` times, each time using the previous state, and returns the final state. A count of zero returns `seed` without calling `step`. A negative count raises an error, consistent with `take`. For example, `2 | iterateN(3, (_ * 2))` gives `16`. Day 14 uses it for the four tilts in a spin and for the remaining spins after a cycle jump.

### Provisional · A leading `|` builds a callable pipeline

At the start of an expression, `| stage | stage` creates a callable. On invocation, its arguments enter the first stage under the usual pipeline arity rules. The callable extends to the end of the enclosing expression. In an argument list, the comma or closing delimiter ends it, so it can be passed directly without another pair of parentheses.

```albatross
spin <- | iterateN(4, | rollNorth | rotateCW)
```

Calling `spin(g)` feeds `g` into `iterateN`. Its callback feeds each intermediate grid into `rollNorth` and then `rotateCW`.

### Agreed · `ord` gives a character's integer code

`ord(Char) → Int` returns the character's Unicode code point. For an ASCII character this is its ASCII code, so `ord('H')` gives `72`. Day 15 can use `chars | $ord` to prepare the inputs to its hash reduction.

### Agreed · Text iterates by character

`Text` iterates left to right, yielding one `Char` per Unicode code point. Iterable stages such as `$` and `reduce` can consume text directly. `"A😀" | $ord` yields `[65, 128512]`. Use `chars` to materialize a list of characters explicitly. Day 15 can use `$ord | reduce(0, (acc, x -> (acc + x) * 17 % 256))` to hash text directly.

### Agreed · `replace` changes all matches

`replace(text: Text, pattern: Text | Pattern, replacement: Text) → Text` replaces every non-overlapping match from left to right. For example, `"a-a-a" | replace("-", "")` gives `"aaa"`. Day 15 can remove LF and CRLF line endings before splitting steps with `input | replace(/\r?\n/, "") | split(',')`. Capture references in replacement text remain open.

### Agreed · Min-priority queues for weighted searches

`minQueue()` creates an empty queue. `queue | push(priority, item)` returns a new queue containing the item with its integer priority. `queue | popMin` returns `((priority, item), rest)` for an entry with the lowest priority, or `None` when empty. Only priorities are compared. Equal-priority entries may come out in either order. Dijkstra can use the queue for candidate states and a map for their best known costs.

### Agreed · Local `let` can destructure a pattern

`let pattern <- value in body` accepts the same tuple and list patterns as function parameters. It evaluates `value` once and binds the matched fields in `body`. A shape mismatch raises an error. For example, `let (x, [y, z]) <- (2, [3, 4]) in x + y + z` gives `9`.

### Agreed · `let?` short-circuits on `None`

`let? pattern <- value in body` evaluates `value` once. If it yields `None`, the whole expression yields `None`. Otherwise it matches the pattern and evaluates the body under the same rules as `let`. For Day 17, `let? ((cost, state), rest) <- queue | popMin in visit(cost, state, rest)` handles an empty queue without calling `visit`.

### Agreed · Tail calls use constant call-stack space

A call is in tail position when the calling function returns its result directly. This includes the selected branch of a conditional, the body of a `let` or `let?`, and a final pipeline stage that forwards the call's result. The guarantee also covers mutually recursive functions and callbacks whose result a tail-position stage directly forwards, such as a successful `?|` stage. Day 17's search loop can return its next recursive call directly, keeping call-stack space constant as it processes more states.

### Agreed · Grid transforms preserve the grid type

`shape(g)` returns `[height, width]`. `transpose(Grid<T>) → Grid<T>` swaps the two axes. `g | flip(0)` reverses the order of the rows, and `g | flip(1)` reverses the order of the columns. Other axes raise an error. Day 14 can define `rotateCW <- | transpose | flip(1)`.

### Agreed · `gather` selects list items by index

`items | gather(indices)` returns one item per index, in the given order, including repeats. Negative indices count from the end and out-of-bounds indices raise an error, following regular list indexing. `[10, 20, 30] | gather([2, 0, 2])` gives `[30, 10, 30]`.

### Agreed · `cartesian` pairs every item with every item in another list

`cartesian(List<A>, List<B>) → Seq<(A, B)>` produces pairs lazily. Visit the left list in order and emit all right items in order for each left item. An empty operand yields an empty sequence. For example, `[0, 1] | cartesian(['a', 'b']) | collect` gives `[(0, 'a'), (0, 'b'), (1, 'a'), (1, 'b')]`.

### Agreed · `ray` walks a grid in one direction

`ray(g, pos, dir) → Seq<(List<Int>, T)>` takes a `Grid<T>`, a `[row, col]` origin, and a `[drow, dcol]` step. It starts at `pos .+ dir`, yields `(position, value)` for each in-bounds position, and stops at the first out-of-bounds step. A zero step raises an error. For example, `['ABC'] | grid | ray([0, 0], [0, 1]) | collect` gives `[([0, 1], 'B'), ([0, 2], 'C')]`. Day 17 can use `take(hi)` on the ray to bound a straight run.

### Agreed · `&` folds with or without an explicit seed

`items | &(seed, step)` is shorthand for `items | reduce(seed, step)`. It folds left to right and returns `seed` on empty input. For example, `[2, 3] | &(10, +)` gives `15`. The existing `&step` form takes the first item as its seed and returns `None` on empty input.

### Proposed · `//` is infix integer division

`a // b` would give an integer quotient. Day 18 can write `b // 2` for halving the boundary length. Rounding for negative quotients is open between truncating toward zero like `div` and flooring toward negative infinity.

### Agreed · `//` rounds down

`a // b` returns the integer quotient rounded toward negative infinity and raises an error if `b` is zero. For example, `-7 // 2` gives `-4`. For a positive divisor it pairs with a nonnegative remainder: `-7 = (-4) * 2 + 1`. The truncating operation `div(-7, 2)` gives `-3`.

### Agreed · `cols` returns a list of columns

`cols` accepts a grid, equal-length list rows, or equal-length text rows. It returns a list of columns from left to right, each as a list of items from top to bottom. Text rows yield characters, and uneven row lengths raise an error, as with `transpose`. For example, `["ab", "cd"] | cols` gives `[['a', 'c'], ['b', 'd']]`. Day 18 can use `cols | $f` to solve the two plans stored side by side.

### Agreed · Optional indexing uses `?[...]`

`items?[i]` returns the list item or `None` when the index is out of bounds. Negative list indices count from the end. `map?[key]` returns the value or `None` when the key is absent. An existing value of `None` also returns `None`. Type errors still raise errors. For example, `[10, 20]?[-1]` gives `20`, and `counts?[key] ?? 0` supplies a zero fallback.

`?[` is one token. Write `ready ? [1]` with a space between `?` and `[` to guard a list literal with a one-arm ternary.

### Provisional · `@` accepts a Boolean mask

`items | @mask` with a `List<Bool>` mask keeps each item whose corresponding flag is `true`, in input order. A list and its mask must have equal lengths, as with `zip`. For example, `[10, 20, 30] | @[true, false, true]` gives `[10, 30]`. Day 13 can compute `keep <- a .!= b` once and use `a | @keep` and `b | @keep` to select the mismatched cells from both sides.

### Agreed · `split` can split a list on a separator value

`items | split(separator)` splits at each item equal to the separator and returns a list of segments. It uses ordinary structural equality and keeps empty segments, including at either end. An empty input yields one empty segment. For example, `['O', '#', '#', '.'] | split('#')` gives `[['O'], [], ['.']]`.

### Agreed · `setMany` updates multiple positions in a list or grid

`items | setMany(indices, value)` returns a new collection with the same value assigned to every supplied index. It accepts a finite collection of indices, including a set of grid coordinates, and follows `set`'s indexing rules. Any invalid index raises an error. For example, `[0, 0, 0, 0] | setMany([1, 3], 9)` gives `[0, 9, 0, 9]`.

### Agreed · `outer` applies a function across two axes

`outer(List<A>, List<B>, (A, B) → C) → List<List<C>>` returns one row per left item and one entry per right item in each row, keeping the order of both inputs. An empty left list gives `[]`. An empty right list gives one empty row per left item. For example, `[1, 2] | outer([10, 20], +)` gives `[[11, 21], [12, 22]]`.

### Agreed · `values` returns the values of a map

`values(Map<K, V>) → List<V>` yields one value per entry in the map's iteration order, including duplicate values. An empty map yields `[]`. It is equivalent to taking the second item of every pair in `#map`. Day 19 can score a part with `part | values | sum`.

### Agreed · `cut` returns both halves of an interval

`interval | cut(point)` returns `(left, right)`. Clamp `point` to the interval's bounds, then end the left interval and start the right interval at that point. Both intervals are half-open, and either may be empty. For example, `(14..<21) | cut(11)` gives `(14..<14, 14..<21)`. The length of an interval is its exclusive end minus its start, so an empty interval has length zero. Day 19 cuts at `n` for `< n` and at `n + 1` for `> n`.

### Agreed · `cartesian` accepts any number of lists

`cartesian(a, b, c, …)` lazily yields flat tuples with one item from each input list. The last input varies fastest, and an empty input list yields no tuples. One input yields one-element tuples. With zero inputs, it yields one empty tuple. For example, `[1, 2] | cartesian(['a'], [0, 1]) | collect` gives `[(1, 'a', 0), (1, 'a', 1), (2, 'a', 0), (2, 'a', 1)]`. Day 22 can spread its list of axis ranges into `cartesian` with `~cartesian`.

### Implemented · Shared evaluator for the Advent language

The browser worker and Bun CLI now run the syntax and standard-library contracts above. The reference derives its signatures from the evaluator. The initial version of `switch` returns `None` when no case matches and there is no `else`. Regex captures are text values, with `None` for a capture that did not participate. Overlapping and typed captures, named tuple fields, and an eventually periodic set type are still open.

```albatross
[[seed_line], ...maps] <- input | sections
seeds <- seed_line | ints
seeds | groups(2) | $[first, &+]
```

The test suite exercises syntax and library behavior from the puzzle sketches, including stage-local placeholders, structural coordinates and keys, lazy traversals, tail calls, and variadic products.

### Agreed · `intersection` accepts one or more operands

`intersection(a, b, c, …)` keeps distinct items present in every operand, in first-occurrence order from the first operand. A leading set produces a set. With one list it deduplicates that list. With only intervals it intersects their bounds, returning `None` when there is no overlap between multiple intervals. A single interval is returned unchanged. Zero operands raise an arity error.

```albatross
[[3, 1, 2, 3], [2, 3], [3, 2, 4]] | ~intersection
```

This gives `[3, 2]`. The pipe form `a | intersection(b, c)` also works.

### Agreed · `setIn` updates a nested position by path

`value | setIn([key, index, …], replacement)` follows the path and returns a new value. Intermediate positions must exist. The last step follows `set` rules, including inserting a map key and accepting negative indices in lists and tuples. A compound map key or grid coordinate occupies one path component. An empty path returns the replacement.

```albatross
('/', {'/': []}) | setIn([1, '/'], ['a'])
```

### Agreed · `keys` returns the keys of a map

`keys(Map<K, V>) → List<K>` returns the original keys in map iteration order. An empty map yields `[]`.

### Agreed · `toPairs` returns a map’s entries

`toPairs(Map<K, V>) → List<(K, V)>` returns key-value tuples in map iteration order, just like `#map`. An empty map yields `[]`. Passing the tuples to `fromPairs` rebuilds the map.

### Agreed · `dijkstra` visits nodes in shortest-distance order

`dijkstra(start, neighbors)` returns a lazy sequence of `(distance, node)` pairs. The start has distance zero. The callback returns `(neighbor, weight)` pairs with nonnegative integer weights. Each reachable node is emitted once by structural identity, with its shortest distance from the start. Equal-distance ordering is unspecified. Use `find` to stop at a target or `collect` for the full finite traversal.

### Agreed · `shortestPath` reconstructs a route

`shortestPath(start, target, neighbors)` uses the same weighted neighbor callback as `dijkstra` and stops at the target. It returns `(distance, path)`, with both endpoints in the path. An unreachable target gives `None`. If the start is the target, the result is `(0, [start])`. When routes tie, any shortest route may be returned.

### Agreed · `--` starts a line comment

`--` outside a text or regex literal ignores the rest of the line. `#` continues to enumerate. Use a space between minus signs in subtraction of a negated value, as in `5 - -2`.

### Added · `floor` rounds integer quotients down

`floor(n)` returns the integer unchanged. `floor(n, d)` is the callable form of `n // d`, matching its rounding toward negative infinity and its division-by-zero error. For example, `-7 | floor(2)` gives `-4`.

### Added · `sqrt` returns an integer square root

`sqrt(n)` returns the largest integer whose square is at most `n`, using exact integer arithmetic. For example, `20 | sqrt` gives `4`. Negative inputs raise an error.

### Added · Floating-point numbers

Albatross keeps arbitrary-precision `Int` values and adds finite, 64-bit `Float` values. Decimal and scientific literals such as `2.5`, `.5`, and `1e-3` create floats. `float` parses text or converts numbers, `int` truncates floats toward zero, and `floor` rounds down to an integer. A float zero is falsy. Numeric equality and ordering compare the stored values directly. Equal numeric values share a structural key, including within collections.

`/` always returns a float. `//` returns an integer and stays exact for integer inputs. `+`, `-`, `*`, `%`, and `^` promote mixed operands to floats. The same promotion applies to `sum`, `product`, and `diffs`. Float overflow and division by zero raise errors. `sqrt` retains the exact floor for integers and returns a floating-point square root for floats. Indices, range bounds, and counts still require integers.

### Added · Matrix multiplication and inverse

`matmul(a, b)` multiplies nonempty, rectangular numeric lists or grids when their inner dimensions agree. It returns a list of rows and preserves exact arithmetic with integer inputs. A numeric list on the right acts as a column vector and produces a flat list. `inverse(a)` returns float rows for a nonempty square matrix and raises an error when it is singular at floating-point precision.

### Added · `.+` adds matrices cell by cell

`a .+ b` adds numeric matrices of equal shape. A scalar on either side adds to every cell. A `Grid` on either side produces a `Grid`. Two nested lists produce a nested list.

### Added · `round` returns the nearest integer

`round(n)` rounds halfway values away from zero, so `round(2.5)` gives `3` and `round(-2.5)` gives `-3`. Integer inputs pass through unchanged.

### Added · `sort` and `cycles`

`sort(items)` is shorthand for `sortBy(items, id)`. It uses the same ordering and preserves input order on ties.

`cycles(items, n)` emits one length-`n` window per input position. It wraps as many times as needed, so `[2, 7] | cycles(3)` produces `[[2, 7, 2], [7, 2, 7]]`. The iterable must be finite, the window size must be positive, and empty input gives `[]`.

### Added · Dot broadcasts to the leaves

`.f` and `a .op b` now descend through nested lists and grids. Collection operands must match at every position. A scalar argument is reused at every leaf in its original argument slot. Any grid operand preserves the grid at that level. For example, `[[1, 2], [3, 4]] .== [[1, 9], [3, 4]]` gives `[[true, false], [true, true]]`.

`.[f, g]` still applies each function to its corresponding top-level item, which may itself be a collection.

### Changed · `=` is the standard binding operator

Use `name = expression` and `pattern = expression` for top-level bindings and reassignment. Local bindings use `let pattern = value in body` or `let? pattern = value in body`. `==` still compares values. The deprecated `<-` spelling remains valid in all binding forms and can be mixed with `=` in an existing program.

### Added · `with` expressions apply immutable updates

`value with { [key] = replacement, … }` returns a new value. Updates run left to right, so a repeated key sees the preceding update. Each replacement has its own `_` bound to the current value at the target. A missing final map key gives `None` and can be inserted. Missing intermediate positions and out-of-bounds indices raise errors.

`[a][b]` follows two path components. `[a, b]` targets one compound key or grid coordinate. Keys use the surrounding scope, including any pipeline placeholders. Entries can be separated by commas or newlines.

### Added · `deepCollect` materializes nested sequences

`deepCollect(value)` replaces each finite sequence with a list and recursively visits its items. It preserves the shape and type of surrounding lists, tuples, grids, and maps. It traverses grid cells and map values. Text, intervals, and other values pass through unchanged. `collect` still materializes a single iterable layer.

### Added · `rayFrom` includes the origin

`rayFrom(g, pos, dir)` yields lazy `(position, value)` pairs starting at `pos` and stopping at the first off-grid position. An off-grid origin yields an empty sequence. The step must be nonzero, as with `ray`, which starts at `pos .+ dir`.

### Changed · `flatten` accepts sequences

`flatten` joins one layer of lists or sequences in input order. A sequence as the outer input or as an inner item makes the result a lazy sequence. A list of lists still produces a list.

### Added · Variadic `union`

`union(a, b, …)` combines one or more finite iterables, keeping the first occurrence of each structurally equal item. A leading set produces a set. Other leading iterables produce a list. Spread a list of collections with `| ~union`.

### Added · `cells` enumerates grid cells

`g | cells` returns `([row, col], value)` pairs in row order with zero-based coordinates. It accepts a grid or a rectangular list of rows. `#g` enumerates rows as before.

### Changed · Tuple-destructuring lambdas can be inline

`(a, b) -> expression` accepts one tuple argument and destructures it. It can appear directly in a call, as in `takeWhile((pos, height) -> height < limit)`. The existing `((a, b) -> expression)` spelling also works. `(a, b -> expression)` takes two arguments. A tuple in a `switch` case still uses the arrow as the case separator.

### Added · `takeThrough` includes the stopping item

`takeThrough(items, test)` keeps the prefix through the first match, including the matching item. If no item matches, it keeps the full input. Like `takeWhile`, it preserves laziness for sequences.
