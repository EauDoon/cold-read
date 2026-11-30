"""Unit tests for check_skill.py.  python3 -m unittest discover -s scripts -p 'test_*.py'"""
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import check_skill  # noqa: E402

GOOD = """---
name: "cold-read"
description: 'Blind pass on outgoing work.'
---

# Cold Read

### 6a. Loop rules

Full text in references/loop-rules.md.

- **One lens, one evaluator.** Never merge.
- **Mechanism lens** when the artifact has economics.

Verdicts: CLEAN.
"""
RULES = """# rules

- **One lens, one evaluator.** Two lenses in one brief is one evaluator.
- **Mechanism lens, when the artifact has economics.** Who profits.
"""


def build(root, skill=GOOD, rules=RULES, extra=None):
    folder = root / ".claude" / "skills" / "cold-read"
    (folder / "references").mkdir(parents=True)
    (folder / "SKILL.md").write_text(skill, encoding="utf-8")
    (folder / "references" / "loop-rules.md").write_text(rules, encoding="utf-8")
    for name, body in (extra or {}).items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf-8")


def run(**kwargs):
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp).resolve()
        build(root, **kwargs)
        errors = []
        skill_dir = root / ".claude" / "skills" / "cold-read"
        skill_md = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
        check_skill.check_frontmatter(skill_md, errors)
        check_skill.check_references(skill_dir, skill_md, errors)
        check_skill.check_text(root, errors)
        return errors


class CheckSkillTests(unittest.TestCase):
    def test_good_package_passes(self):
        self.assertEqual(run(), [])

    def test_wrong_name_fails(self):
        errors = run(skill=GOOD.replace('"cold-read"', '"warm-read"'))
        self.assertTrue(any("name must be cold-read" in e for e in errors))

    def test_description_at_limit_passes_and_over_fails(self):
        at = GOOD.replace("Blind pass on outgoing work.", "x" * 220)
        over = GOOD.replace("Blind pass on outgoing work.", "x" * 221)
        self.assertEqual(run(skill=at), [])
        self.assertTrue(any("221 characters" in e for e in run(skill=over)))

    def test_double_quoted_description_fails(self):
        errors = run(skill=GOOD.replace("'Blind pass on outgoing work.'", '"Blind pass."'))
        self.assertTrue(any("single-quoted" in e for e in errors))

    def test_missing_reference_file_fails(self):
        errors = run(skill=GOOD.replace("Verdicts:", "See references/missing.md.\n\nVerdicts:"))
        self.assertTrue(any("references/missing.md" in e for e in errors))

    def test_duplicate_rule_keys_are_not_hidden_by_set_comparison(self):
        changed = GOOD.replace("Verdicts:", "- **One lens repeated.** Unexpected extra rule.\n\nVerdicts:")
        self.assertTrue(any("duplicate loop rule key 'one lens'" in e for e in run(skill=changed)))
        changed = RULES + "- **One lens repeated.** Unexpected extra rule.\n"
        self.assertTrue(any("duplicate loop rule key 'one lens'" in e for e in run(rules=changed)))

    def test_rule_missing_from_reference_fails(self):
        errors = run(rules=RULES.replace("- **Mechanism lens, when the artifact has economics.** Who profits.\n", ""))
        self.assertTrue(any("mechanism lens" in e and "not in references" in e for e in errors))

    def test_rule_missing_from_skill_fails(self):
        errors = run(rules=RULES + "- **Divergence stop.** Stop.\n")
        self.assertTrue(any("divergence stop" in e and "not in SKILL.md" in e for e in errors))

    def test_dashes_fail_as_characters_and_entities(self):
        for dash in (chr(0x2014), chr(0x2013), "&mdash;", "&ndash;", "&#8212;", "&#x2013;"):
            self.assertEqual(check_skill.line_problems(f"a {dash} b"), ["an em or en dash"])
        self.assertEqual(check_skill.line_problems("a - b, 3 to 5, well-formed"), [])

    def test_dashes_fail_as_script_and_style_escapes(self):
        for dash in ("\\u2014", "\\u2013", "\\u{2014}", "\\x{2013}", "\\2014 ", "\\002013"):
            self.assertEqual(check_skill.line_problems(f'a "{dash}" b'), ["an em or en dash"], dash)
        self.assertEqual(check_skill.line_problems("12014 and u2014 and \\u2015"), [])

    def test_dash_in_svg_fails(self):
        errors = run(extra={"assets/banner.svg": f"<svg><text>a {chr(0x2014)} b</text></svg>"})
        self.assertTrue(any("assets/banner.svg:1" in e for e in errors))

    def test_private_strings_fail(self):
        samples = ["C:" + "\\Users\\" + "someone", "/mnt" + "/project-files/x", "/Users" + "/someone/x",
                   "collection:" + "//53b79256-36af", "someone" + "@example.com"]
        for sample in samples:
            self.assertEqual(len(check_skill.line_problems(sample)), 1, sample)
        self.assertEqual(check_skill.line_problems("Co-Authored-By: Claude <noreply@anthropic.com>"), [])

    def test_package_versions_are_not_email_addresses(self):
        for sample in ("npx serve@14.2.4 docs", "uses: actions/checkout@v7", "three@0.160.0"):
            self.assertEqual(check_skill.line_problems(sample), [], sample)
        self.assertEqual(len(check_skill.line_problems("someone" + "@mail.example.co.uk")), 1)

    def test_email_inside_markdown_emphasis_or_before_a_suffix_fails(self):
        address = "someone" + "@example.com"
        for sample in (f"contact _{address}_ now", f"__{address}__", f"EMAIL={address}_old", f"mail {address}-team"):
            self.assertEqual(len(check_skill.line_problems(sample)), 1, sample)

    def test_backslash_year_paths_and_short_escapes_are_not_dashes(self):
        for sample in ("C:\\2013\\reports", "archive\\2014\\q3.xlsx", "\\u02014"):
            self.assertEqual(check_skill.line_problems(sample), [], sample)
        for sample in ('content: "\\2014\\00a0"', "\\U00002014", "\\2013;"):
            self.assertEqual(check_skill.line_problems(sample), ["an em or en dash"], sample)

    def test_css_dash_before_another_css_escape_fails_and_year_month_path_passes(self):
        for sample in ('content: "\\2014\\a0"', 'content: "\\2009\\2013\\2009"', "'content: \"\\\\2014\\\\00a0\"'",
                       'content: "\\2014, "', 'content: "\\2013."', 'content: "\\2014\\00a0Source"',
                       'content: "\\2014\\a0Source"', 'content: "\\2014\\201C"', 'content: "\\2014\\0201CQuoted"',
                       'content: "\\2014\\01F600"'):
            self.assertEqual(check_skill.line_problems(sample), ["an em or en dash"], sample)
        for sample in ("reports\\2014\\03\\summary.csv", "D:\\backup\\2013\\01\\jan.zip", "archive\\2014.zip",
                       "logs\\2014-01", "logs\\2013\\0612.log", "reports\\2014\\12", "reports\\2014\\feb",
                       '"path": "C:\\\\reports\\\\2014\\\\12"', "logs\\2014\\2014-01-05.log",
                       "C:\\tickets\\2014\\2231", "copy D:\\orders\\2013\\2087 E:\\out"):
            self.assertEqual(check_skill.line_problems(sample), [], sample)

    def test_known_limits_of_the_css_dash_rule_are_pinned(self):
        # These read the same as CSS, so the check reports them. The CHANGELOG states each one.
        for sample in ("archive\\2014 next", "Copy from D:\\backup\\2014, then delete.", "fy\\2014\\2015",
                       "plots\\2014\\A0\\poster.pdf", '"file": "D:\\\\scans\\\\2014\\\\0001.tif"'):
            self.assertEqual(check_skill.line_problems(sample), ["an em or en dash"], sample)
        # These read the same as a path, so the check does not report them.
        for sample in ('content: "\\2014Source"', 'content: "\\2014-"', 'content: "\\2013\\0a"'):
            self.assertEqual(check_skill.line_problems(sample), [], sample)

    def test_long_run_of_css_dash_escapes_is_checked_in_linear_time(self):
        # Guards the lookahead bound. CPU time, so a busy machine cannot fail it.
        import time
        line = "\\2014" * 10000 + "X"
        start = time.process_time()
        self.assertEqual(check_skill.line_problems(line), [])
        self.assertLess(time.process_time() - start, 2.0)

    def test_prerelease_package_version_is_not_an_email(self):
        for sample in ("pkg@1.0.0-alpha.beta-1", "next@15.0.0-canary.rc-3", "tool@2.0.0.dev_1", "mod@v1.2.0-rc.next-1"):
            self.assertEqual(check_skill.line_problems(sample), [], sample)
        # A host is a version only when its first two labels are numbers.
        for host in ("163.com", "24.7chat.com", "1.2go.com", "v2.0x.org", "1.2-go.com", "24.7-support.example.com"):
            self.assertEqual(len(check_skill.line_problems("someone" + "@" + host)), 1, host)

    def test_broken_relative_link_fails(self):
        errors = run(extra={"README.md": "[rules](docs/none.md) and <img src=\"assets/none.svg\">"})
        self.assertEqual(sum("broken relative link" in e for e in errors), 2)

    def test_links_in_code_and_external_links_are_skipped(self):
        body = "`[x](nope.md)`\n\n```\n[y](nope.md)\n```\n\n[z](https://example.com) [top](#top) [ok](LICENSE)\n"
        self.assertEqual(run(extra={"README.md": body, "LICENSE": "text"}), [])

    def test_link_outside_the_repo_fails(self):
        errors = run(extra={"README.md": "[up](../../outside.md)"})
        self.assertTrue(any("broken relative link" in e for e in errors))


if __name__ == "__main__":
    unittest.main()
