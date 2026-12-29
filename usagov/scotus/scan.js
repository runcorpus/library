// Executed by mutool run. ABBYY supplies word boundaries in these scans.
// Inferring additional spaces from glyph widths can split every digit in a
// page number. Walk the text layer in reading order, including empty leaves.
var pdf = new PDFDocument(scriptArgs[0]);
var lines, line;
var visitor = {
  beginLine: function () { line = []; },
  onChar: function (character) { line.push(character); },
  endLine: function () { lines.push(line.join("")); },
  endTextBlock: function () { lines.push(""); }
};
for (var i = Number(scriptArgs[1]) - 1; i < Number(scriptArgs[2]); i++) {
  lines = [];
  pdf.loadPage(i).toStructuredText("inhibit-spaces").walk(visitor);
  print(lines.join("\n") + "\f");
}
