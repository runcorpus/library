import { list, stream } from "../_lib/stream";

type Edition = {
  id: number; gid: string; name: string; artist: string; comment: string; aliases: string;
  group_gid: string; group_name: string; group_artist: string; status: string | null; barcode: string | null;
  formats: string; events: string; labels: string;
};

// Keep each territory with its date and each imprint with its own
// catalog number. Independent aggregates avoid multiplying those pairs.
await stream<Edition>("release", `
  SELECT r.id, r.gid, r.name, r.comment, c.name artist, r.barcode, s.name status,
    g.gid group_gid, g.name group_name, gc.name group_artist,
    (SELECT json_group_array(name ORDER BY name) FROM release_alias WHERE parent=r.id) aliases,
    (SELECT json_group_array(f.name ORDER BY m.position) FROM medium m
     JOIN medium_format f ON f.id=m.format WHERE m.parent=r.id) formats,
    (SELECT json_group_array(concat_ws(' · ', date, country) ORDER BY date IS NULL, date, country) FROM (
      SELECT e.date, a.name country FROM release_country e JOIN area a ON a.id=e.country WHERE e.parent=r.id
      UNION ALL
      SELECT date, NULL FROM release_unknown_country WHERE parent=r.id
    )) events,
    (SELECT json_group_array(concat_ws(' · ', l.name, nullif(i.catalog,'')) ORDER BY l.name, i.catalog)
     FROM release_label i LEFT JOIN label l ON l.id=i.label WHERE i.parent=r.id) labels
  FROM release r JOIN artist_credit c ON c.id=r.credit
  JOIN release_group g ON g.id=r.parent JOIN artist_credit gc ON gc.id=g.credit
  LEFT JOIN release_status s ON s.id=r.status
  WHERE r.id > ? ORDER BY r.id
`, row => {
  const formats = list(row.formats);
  const events = list(row.events);
  const labels = list(row.labels);
  return {
    details: [
      "Release by " + row.artist,
      events?.[0],
      formats && [...new Set(formats)].join(", "),
      labels?.[0], row.status, row.comment,
    ],
    meta: {
      group_url: "https://musicbrainz.org/release-group/" + row.group_gid,
      group_title: row.group_name !== row.name ? row.group_name : undefined,
      group_artist: row.group_artist !== row.artist ? row.group_artist : undefined,
      status: row.status ?? undefined, formats, events, labels,
      barcode: row.barcode || undefined,
    },
  };
});
