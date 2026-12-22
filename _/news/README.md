# News

News (`_/news`) brings together recent English-language stories from public
feeds. It covers general and local news, business, technology, science, health,
sports, gaming, entertainment, travel, automotive, education, and lifestyle.

## What you can do

- **Search recent news by topic, person, or outlet.** Query in everyday
  language—for example, “interest rate decision”, “semiconductor export
  controls”, “Champions League”, or “Associated Press”—and use retained fields
  such as `source`, `publisher`, `category`, `authors`, `date`, and
  `first_seen_at` to inspect results.
- **Route to original publisher articles.** Each match returns its canonical
  article URL along with retained feed metadata (`title`, optional
  `description`, `date`, `updated_at`, `first_seen_at`, `source`, optional
  `publisher`, `category`, and optional `authors`).
- **Choose a rolling time window.** Run `corpus add _/news:today` for
  the last 24 hours, `corpus add _/news:thisweek` for the last 7 days,
  or `corpus add _/news:thismonth` for the last 30 days.
  `_/news:latest` points to the same snapshot as `_/news:thisweek`.
  [Install Corpus](https://runcorpus.com/install).

## Coverage

Coverage is limited to stories that appear in the selected feeds. Open the
link in each result to read the full article on the publisher’s site.

[View the full list of news sources on GitHub](https://github.com/runcorpus/library/blob/main/_/news/feeds.yaml).
