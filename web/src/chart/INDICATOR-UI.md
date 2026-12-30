# Indicator colours, settings and status

What an indicator definition can declare. The host does the rest; no indicator needs its own dialog.

## Theme roles
Use a role wherever a colour string goes: the default of a `color` or `color[]` input, or a colour returned in plots, fills, levels or shapes.

    { name: 'colors', label: 'Colors', type: 'color[]', default: ['theme:line1', 'theme:up/40'], labels: ['Average', 'Band'] }

Roles: `up down accent text muted warn zero bg line1 line2 line3 line4 line5 line6 line7 line8`. `/40` is 40% opacity.
Lines: 1 blue, 2 amber, 3 green, 4 purple, 5 teal, 6 pink, 7 orange, 8 slate. Hex, rgb and named colours still work.

Inputs are real colours by the time `compute()` runs, and it runs again on a theme change. Do not call `alpha('theme:up', 40)` on a literal role: write `theme:up/40`.

## Saved colours
Only colours the user chose are stored (`v: 2` entries; `null` in a list means "follow the default"). In an older entry, a colour equal to the default of that time (`legacy-color-defaults.js`, frozen) or to today's default counts as not chosen; any other colour is kept exactly. Do not edit the frozen list when changing a default.

## Settings
- `tab: 'inputs' | 'style'` on an input overrides the automatic tab (`ui/settings-form.js`, `tabOf`).
- `labels: [...]` names `color[]` entries; `optionLabels: { value: text }` words select options, the stored value stays.
- `perSymbol: true` keeps an input out of "my default" and templates.
- `intervals: { min, max }` in seconds limits where it can work. `needs: ['sessionBars']` implies 1 minute to 4 hours. The user's own choice is saved as `tfs`.

## Status
The host works out the usual reasons from `needs` and the data. Return `reason` to be exact: a kind (`needs-trades`, `needs-orders`, `needs-book`, `history`, `loading`, `unavailable`, `empty`) or `{ kind, text, detail }`. `needs: ['orders']` means order-by-order data; `minBars(inputs)` gives the history needed. A `status` string is a note beside the values, or the reason when nothing is drawn.
