# Evaluating `multilocale missing`

How often is `multilocale missing` right? This harness answers it on open-source
codebases whose translation catalogs serve as ground truth, one per ecosystem,
each pinned to the commit the numbers below were measured on.

```bash
node evaluation/evaluate.js                    # every corpus, fetched on first run
node evaluation/evaluate.js rallly-i18next --details
node evaluation/evaluate.js --json report.json --corpora /path/to/cache
```

The first run makes a shallow, sparse fetch of each pinned commit into
`~/.cache/multilocale-missing-evaluation`. Nothing a corpus contains is ever
executed: its files are read and scored. Inside the monorepo the Multilocale
examples are scored too.

## What is measured

For each corpus, **E** is the set of keys the command extracts, **D** the keys
the catalog defines, and **U** the keys the oracle says the code uses: D itself,
or D minus the keys a tool like i18n-tasks is told to ignore.

- **Precision** is the share of E found in D, counting a key that names a group
  of D (`trans('editor')`) and a key the framework provides (`validation.*` in
  Laravel, `date.*` in Rails) as correct. A key outside D is a false positive
  for this table, and often a real missing translation in the codebase (see
  below).
- **Recall** is the share of U the command extracts. The second recall also
  counts keys it only infers from a dynamic call (`t(option.label)` over
  options defined in the same file).
- **Recall of referenced keys** leaves out the keys that appear nowhere in the
  code or that the framework reads by itself, which no static tool can find.

Every key of U the command misses is sorted by why:

| Bucket      | Meaning                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------- |
| literal     | the key appears quoted in the code: a call the extractor does not read, or a coincidence  |
| dynamic     | the key matches the outline of a call the command reports as built at runtime (`admin.*`) |
| implicit    | the framework reads it with no call in the code (`validation.required`)                   |
| not in code | nowhere in the code: built from data at runtime, or a dead catalog entry                  |

## Corpora

| Corpus                 | Ecosystem                      | Ground truth                                                   | Commit       |
| ---------------------- | ------------------------------ | -------------------------------------------------------------- | ------------ |
| `mastodon-formatjs`    | React + react-intl (FormatJS)  | `en.json` written by `formatjs extract`, checked in CI         | `46fe6b9849` |
| `mastodon-rails`       | Rails i18n in Ruby, HAML, ERB  | `config/locales/*en.yml`, recall against i18n-tasks' used keys | `46fe6b9849` |
| `icecubes-swiftui`     | SwiftUI                        | `Localizable.xcstrings`: Xcode extraction plus hand-added keys | `98098b9c4b` |
| `netbox-django`        | Django, Python and templates   | `django.po` written by `makemessages`                          | `cf6d3f0319` |
| `rallly-i18next`       | Next.js + react-i18next        | `app.json` written by i18next-cli with `removeUnusedKeys`      | `5e8505eae2` |
| `lingui-vite`          | React + Lingui                 | `en.po` written by `lingui extract`                            | `bbaae0e8d3` |
| `next-intl-app-router` | Next.js App Router + next-intl | `messages/en.json`, by hand                                    | `cdb3d37d1c` |
| `uptime-kuma-vue`      | Vue 3 + vue-i18n               | `src/lang/en.json`, by hand                                    | `02d50124a7` |
| `gallery-flutter`      | Flutter gen-l10n               | `intl_en.arb`, by hand                                         | `d12640d4b0` |
| `antennapod-android`   | Android: Java, Kotlin, XML     | `res/values/*.xml` of every module, by hand                    | `08107984b8` |
| `bookstack-laravel`    | Laravel, PHP and Blade         | `lang/en/*.php`, by hand                                       | `0b6b667e0d` |

A catalog written by the ecosystem's own extractor is the strongest oracle: it
holds exactly what that extractor reads. A catalog kept by hand can hold dead
keys, which then count as misses here.

## Results (2026-11-11)

| Corpus                 | Files | Used keys | Precision | Recall | + inferred | Of referenced keys | Missed: literal / dynamic / implicit / not in code |
| ---------------------- | ----: | --------: | --------: | -----: | ---------: | -----------------: | -------------------------------------------------- |
| `mastodon-formatjs`    |   323 |     1,465 |    100.0% |  99.9% |      99.9% |             100.0% | 0 / 0 / 0 / 1                                      |
| `mastodon-rails`       |   482 |     1,974 |    100.0% |  75.1% |      75.1% |              76.5% | 0 / 455 / 0 / 37                                   |
| `icecubes-swiftui`     |   176 |       732 |     90.9% |  94.7% |      94.7% |              98.3% | 12 / 0 / 0 / 27                                    |
| `netbox-django`        |   568 |     4,127 |    100.0% |  99.8% |      99.8% |              99.9% | 4 / 1 / 0 / 2                                      |
| `rallly-i18next`       |   294 |     1,297 |    100.0% | 100.0% |     100.0% |             100.0% | 0 / 0 / 0 / 0                                      |
| `lingui-vite`          |     1 |         3 |    100.0% | 100.0% |     100.0% |             100.0% | 0 / 0 / 0 / 0                                      |
| `next-intl-app-router` |     9 |        20 |    100.0% | 100.0% |     100.0% |             100.0% | 0 / 0 / 0 / 0                                      |
| `uptime-kuma-vue`      |   173 |     1,652 |     99.7% |  88.1% |      89.1% |              97.0% | 16 / 29 / 0 / 135                                  |
| `gallery-flutter`      |    83 |       802 |    100.0% |  97.4% |      97.4% |             100.0% | 0 / 0 / 0 / 21                                     |
| `antennapod-android`   |   315 |       897 |     99.9% |  99.1% |      99.1% |             100.0% | 0 / 0 / 0 / 8                                      |
| `bookstack-laravel`    |   357 |     1,540 |     99.9% |  81.9% |      81.9% |              89.1% | 1 / 153 / 87 / 37                                  |

The whole run scans about 2,800 files in under 10 seconds.

## What the remaining differences are

Every difference was read in the code. Most "false positives" are real defects
of the corpus that the command reports correctly:

- **IceCubes, 69 keys outside the catalog.** SwiftUI looks up every
  `Text("Range")` or `Label("Block User")` literal; these are absent from the
  app's only catalog (56 are in Swift packages and 12 in the widget extension,
  whose strings Xcode does not extract into it), so they show in English in
  every language. `"accessibility.tabs.profile.picker.boosts"` is read out as a
  raw key by VoiceOver. Five are names that need no translation (`DeepL`,
  `Apple Translate`, `SF Rounded`, `Open Dyslexic`, `Hyper Legible`).
- **BookStack, `trans('entities.comment_deleted')`.** The catalog has only
  `comment_deleted_success`, so the API answers with the raw key.
- **Uptime Kuma, four keys.** `this.$root.toastError("Docker Host not found!")`
  goes through a wrapper around `$t()` that the command detects; the message is
  not in `en.json`.
- **NetBox, `"No results found"`.** Used in `extras/tables/tables.py` and
  missing from `django.po` since `makemessages` last ran.
- **AntennaPod, two keys.** `app_name` comes from a Gradle `resValue`, which no
  resource file shows; one `R.array` in a test is an integer array.

The misses fall into four kinds, and the first three are out of reach of any
static extractor:

- **Keys built from data at runtime** (Mastodon's 455: action-log types,
  role privileges, server checks, browsers). The command reports each call with
  its outline (`admin.action_logs.action_types.*`) under `--dynamic`. About 45
  of them iterate a literal list in a view (`%i(username by_domain).each`),
  which a future Ruby inference could resolve.
- **Keys read by the framework**: Laravel's `validation.*`, `passwords.*` and
  `pagination.*`, Rails' `date.*` and `activerecord.*`. The presets declare
  them, so they are never reported missing or unused.
- **Keys that appear nowhere**: dead entries in hand-kept catalogs (Uptime
  Kuma's backup feature was removed; `Import Backup` and `alertNoFile` remain).
- **Literals the extractor does not read**, the only extractor defects: NetBox's
  `_("…{type}".format(type=t))` and `_(f"…")`, which pass a computed string to
  gettext (`makemessages` extracts the literal, but the runtime key never
  matches it: a bug in the corpus); IceCubes' `var title: String { … }`
  enums, which are localized later through `LocalizedStringKey(title)` and so
  look like plain strings.

## Adding a corpus

Add an entry to `corpora.js` with the repository, the commit, the paths a
sparse checkout needs, the presets, and an `oracleKeys(root, files)` that reads
the catalog. Prefer a corpus whose catalog its own tooling writes in CI.
