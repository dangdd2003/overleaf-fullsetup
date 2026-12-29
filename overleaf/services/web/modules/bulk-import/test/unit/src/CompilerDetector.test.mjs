import { describe, expect, it } from "vitest";
import { detectCompiler } from "../../../app/src/CompilerDetector.mjs";

const docs = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [
      path,
      { lines: text.split("\n") },
    ]),
  );
const detect = (main, others = {}) =>
  detectCompiler(docs({ "/main.tex": main, ...others }), "/main.tex");

describe("CompilerDetector", () => {
  it.each([
    ["% !TEX program = xelatex", "xelatex"],
    ["%!TeX TS-program = lualatex", "lualatex"],
    ["% !TEX program = pdflatex\n\\usepackage{fontspec}", "pdflatex"],
  ])("follows the magic comment %s", (source, expected) => {
    expect(detect(source)).toBe(expected);
  });

  it.each([
    ["$pdf_mode = 4;", "lualatex"],
    ["$pdf_mode = 5;", "xelatex"],
    ["$pdflatex = 'xelatex %O %S';", "xelatex"],
    ["# $pdf_mode = 5;", undefined],
  ])("reads latexmkrc %s", (rc, expected) => {
    expect(detect("\\documentclass{article}", { "/latexmkrc": rc })).toBe(
      expected,
    );
  });

  it.each([
    ["\\newif\\ifpdf\n\\usepackage{fontspec}", "xelatex"],
    ["\\usepackage{fontspec}\\ifpdf A\\else B\\fi", "xelatex"],
    ["\\ifLuaTeX\\directlua{x}\\fi\\usepackage{fontspec}", "xelatex"],
    ["\\ifpdf\\ifnum1=2 A\\fi\\usepackage{luacode}\\fi", undefined],
    ["\\ifxetex\\usepackage{fontspec}\\fi\\directlua{x}", "lualatex"],
    [
      "\\ifthenelse {\\boolean{xetex}}{\\usepackage{luacode}}{}\\usepackage{fontspec}",
      "xelatex",
    ],
    ["\\ifthenelse{\\boolean{xetex}}{\\usepackage{fontspec}}{}", undefined],
    ["\\usepackage{fontawesome5,academicons}", undefined],
    ["\\usepackage{fontspec}", "xelatex"],
    [
      "\\usepackage[a4paper]{geometry}\\usepackage{amsmath, unicode-math}",
      "xelatex",
    ],
    ["\\documentclass[11pt]{ctexart}", "xelatex"],
    ["\\usepackage{fontspec}\\usepackage{luacode}", "lualatex"],
    ['\\directlua{tex.print("x")}', "lualatex"],
    ["\\usepackage{pstricks}", "latex"],
    ["\\usepackage{pstricks}\\usepackage{auto-pst-pdf}", undefined],
    ["% \\usepackage{fontspec}", undefined],
    ["\\documentclass{article}\\usepackage[utf8]{inputenc}", undefined],
    [
      "\\usepackage{iftex}\\ifPDFTeX\\else\\usepackage{fontspec}\\fi",
      undefined,
    ],
  ])("infers the engine from %s", (source, expected) => {
    expect(detect(source)).toBe(expected);
  });

  it("does not follow a conditional include unless also loaded unconditionally", () => {
    const files = { "/fonts.tex": "\\usepackage{fontspec}" };
    const guarded = "\\ifXeTeX\\input{fonts}\\fi";
    expect(detect(guarded, files)).toBeUndefined();
    expect(detect(guarded + "\\input{fonts}", files)).toBe("xelatex");
  });

  it("skips oversized lines but still scans normal lines", () => {
    const long = "x".repeat(5000);
    expect(
      detect(
        `% !TeX program = latex ${long}\n\\directlua{x}${long}\n\\usepackage{fontspec}`,
        { "/latexmkrc": `$pdf_mode = 4; # ${long}` },
      ),
    ).toBe("xelatex");
  });

  it("shares a bounded scan across included files", () => {
    const body = ("x".repeat(4000) + "\n").repeat(40);
    expect(
      detect("\\input{one}\\input{two}", {
        "/one.tex": body,
        "/two.tex": body + "\\usepackage{fontspec}",
      }),
    ).toBeUndefined();
  });

  it("follows local files and survives include cycles", () => {
    expect(
      detect("\\input{setup/preamble}", {
        "/setup/preamble.tex": "\\usepackage{setup/fonts}\\input{main}",
        "/setup/fonts.sty": "\\RequirePackage{fontspec}",
      }),
    ).toBe("xelatex");
  });

  it("detects a Typst main file only when the owner may use Typst", () => {
    const detectTypst = (allowed) =>
      detectCompiler(
        docs({ "/main.typ": "= Title", "/latexmkrc": "$pdf_mode = 4;" }),
        "/main.typ",
        allowed,
      );
    expect(detectTypst(true)).toBe("typst");
    expect(detectTypst(false)).toBe("lualatex");
  });

  it("ignores files the main document does not load", () => {
    expect(detect("hello", { "/old.tex": "\\usepackage{fontspec}" })).toBe(
      undefined,
    );
  });
});
