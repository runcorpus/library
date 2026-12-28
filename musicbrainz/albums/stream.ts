import { list, stream } from "../_lib/stream";

type Group = {
  id: number; gid: string; name: string; artist: string; comment: string;
  kind: string | null; secondary: string; aliases: string; first_date: string | null; editions: number;
};

// Include all statuses and use the earliest known year even when a
// country or the rest of a date is missing. Keep groups with no editions.
await stream<Group>("release_group", `
  SELECT g.id, g.gid, g.name, g.comment, c.name artist, t.name kind,
    (SELECT json_group_array(name ORDER BY name) FROM release_group_alias WHERE parent=g.id) aliases,
    (SELECT json_group_array(s.name ORDER BY s.name) FROM release_group_secondary_type_join j
     JOIN release_group_secondary_type s ON s.id=j.kind WHERE j.parent=g.id) secondary,
    (SELECT count(*) FROM release WHERE parent=g.id) editions,
    (SELECT min(date) FROM (
      SELECT e.date FROM release r JOIN release_country e ON e.parent=r.id WHERE r.parent=g.id
      UNION ALL
      SELECT u.date FROM release r JOIN release_unknown_country u ON u.parent=r.id WHERE r.parent=g.id
    ) WHERE date NOT LIKE '?%') first_date
  FROM release_group g JOIN artist_credit c ON c.id=g.credit
  LEFT JOIN release_group_primary_type t ON t.id=g.kind
  WHERE g.id > ? ORDER BY g.id
`, row => {
  const secondary = list(row.secondary);
  return {
    details: [
      (row.kind || "Release group") + " by " + row.artist,
      secondary?.join(", "),
      row.first_date && "Earliest dated release " + row.first_date,
      row.editions + (row.editions === 1 ? " edition" : " editions"),
    ],
    meta: {
      type: row.kind ?? undefined,
      secondary_types: secondary,
      first_date: row.first_date ?? undefined,
      editions: row.editions,
    },
  };
});
