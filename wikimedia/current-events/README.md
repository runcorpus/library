# Wikimedia Current Events

Wikimedia Current Events (`wikimedia/current-events`) is an English-language
archive of daily world event summaries and cited news URLs curated on English
Wikipedia's [Portal:Current events](https://en.wikipedia.org/wiki/Portal:Current_events).

## What you can do

- **Search breaking and historical world events by summary, topic, or category.**
  Query in natural language—for example, "NZ election coalition", "ECB president",
  "Yemen airstrikes", or "SpaceX satellites"—using full summary text, inherited
  topic labels, and categories.
- **Route directly to primary news reporting.** Each match returns the cited
  external news URL (`url`) alongside retained metadata (`title`, `description`,
  `date`, `updated_at`, `category`, `topics`, `sources`, and `wikipedia_path`).
- **Search across years.** Run `corpus beta add wikimedia/current-events:latest`
  to add the archive. The `date` field identifies the earliest daily page
  citing a result. [Install Corpus](https://runcorpus.com/install).

## Attribution and coverage

Event summaries, topic hierarchies, and categories originate from English
Wikipedia's `Portal:Current events` daily pages, contributed by Wikipedia editors
and available under CC BY-SA 4.0. Only bullet entries with an external citation
URL are indexed. Coverage varies by day, especially in the early years.
The importer does not fetch or store external publisher articles.
Open `url` to read the cited reporting or prepend `https://en.wikipedia.org` to
`wikipedia_path` to view the Wikipedia daily entry and revision history.
