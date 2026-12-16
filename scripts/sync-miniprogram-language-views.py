from pathlib import Path
import json
import os
import re
import sys

root = Path(os.environ.get("MBOX_MINIPROGRAM_SOURCE_ROOT") or Path(__file__).resolve().parents[1] / "miniprogram").resolve()
cjk = re.compile("[\u3400-\u9fff]")


def lookup(expr, fast):
    if fast:
        # WXS copies object arguments. Resolve the dictionary entry in WXML
        # before crossing that boundary, including for accessible labels.
        return "i.label(uiLabels[" + expr + "], " + expr + ")"
    return "i.t(uiLabels, " + expr + ")"


def literal(s, fast):
    if not cjk.search(s):
        return s
    k = s.strip()
    expr = "'" + k.replace("\\", "\\\\").replace("'", "\\'") + "'"
    return s[:len(s) - len(s.lstrip())] + "{{" + lookup(expr, fast) + "}}" + s[len(s.rstrip()):]



def binding(s, path):
    e = s[2:-2].strip()
    # Keep the count numeric and label it once in each language.
    e = e.replace("(visibleProducts.length + visibleTickets.length) + ' 款'", "i.t(uiLabels, '菜单项目数') + ' ' + (visibleProducts.length + visibleTickets.length)")
    fast = path.parent.name in ("order", "home")
    m = re.fullmatch(r"(item|option|line|product|detailProduct)\.name", e)
    if m and path.parent.name in ["order", "account", "launch-popup"]:
        v = m[1]
        if fast:
            key = v + ".productId || " + v + ".id"
            name = v + ".name"
            return "{{i.menuName(" + name + ", " + key + ", uiProducts[" + key + "], uiNames[" + name + "], uiLabels[" + name + "])}}"
        return "{{i.product(uiProducts, uiNames, uiLabels, " + v + ")}}"
    if path.parent.name == "status" and e == "item.detail":
        return "{{" + lookup(e, fast) + "}}"
    if e == "product.componentsText":
        return "{{i.parts(uiProducts, uiNames, uiLabels, product.components, product.componentsText)}}"
    if e == "item.productName":
        return "{{i.product(uiProducts, uiNames, uiLabels, {productId:item.productId, name:item.productName})}}"
    if e == "unit.label":
        return "{{i.choices(uiNames, unit.label)}}"
    if e == "item.productKind === 'bundle' ? (item.includedText || item.description) : item.description":
        return "{{item.productKind === 'bundle' && item.includedText ? i.parts(uiProducts, uiNames, uiLabels, item.bundleComponents, item.includedText) : uiMenuDescriptions[item.productId] || item.description}}"
    if fast and e.startswith("i.fill("):
        pattern, args = e[len("i.fill("):].split(",", 1)
        return "{{i.fill(" + lookup(pattern, fast) + "," + args + "}}"
    if fast and e in ("item.savingsText", "detailProduct.savingsText"):
        return "{{i.savings(" + e + ", uiLabels['组合省'], uiLabels['至少省'])}}"
    if fast and e in ("item.salesTimeText", "detailProduct.salesTimeText", "detailProduct.salesTimeText || detailProduct.supplyDescription"):
        return "{{i.hours(" + lookup(e, fast) + ", uiLabels['次日'])}}"
    if e == "detailProduct.description":
        return "{{uiMenuDescriptions[detailProduct.productId] || detailProduct.description}}"
    if e == "detailProduct.includedText":
        return "{{i.parts(uiProducts, uiNames, uiLabels, detailProduct.bundleComponents, detailProduct.includedText)}}"
    if cjk.search(e) or re.search(
        r"(?:[Tt]ext|[Ll]abel|[Tt]itle|[Ss]tatus|[Mm]essage|[Ee]rror|[Hh]int|[Rr]eason|[Ss]ubject|[Kk]icker|[Aa]ction|[Dd]escription|taste|item\.name|[Ss]ummary|[Ee]yebrow|[Hh]eading|[Ss]ubtitle|[Cc]opy|[Ss]tate)$",
        e,
    ):
        if " + " in e:
            e = re.sub(
                r"'([^']*[\u3400-\u9fff][^']*)'(?=\s*\+)",
                lambda m: lookup(m[0], fast),
                e,
            )
        return "{{" + lookup(e, fast) + "}}"

    return s


def value(s, path):
    return "".join(
        binding(p, path) if p.startswith("{{") else literal(p, path.parent.name in ("order", "home"))
        for p in re.split(r"({{[\s\S]*?}})", s)
    )


scoped_keys = {"home": set(), "launch-popup": set()}


def write_generated(path, content):
    if "--check" in sys.argv:
        if not path.exists() or path.read_text() != content:
            sys.exit("Stale language view: " + str(path))
    else:
        path.write_text(content)


def render(path):
    src = path.read_text()
    marker = "<!-- Default language -->\n"
    end = "\n<!-- End default language -->"
    if marker in src:
        original = src.split(marker, 1)[1]
        body, suffix = original.split(end + "\n</block>", 1)
        src = body + (suffix if suffix.strip() else "")

    def tag(m):
        tag = m[0]
        if tag.startswith("<!--"):
            return tag
        tag = re.sub(
            r'\b(aria-label|placeholder|action-text|message|title)="([^"]*)"',
            lambda a: a[1] + '="' + value(a[2], path) + '"',
            tag,
        )
        if tag.startswith("<template "):
            tag = tag.replace('data="{{', 'data="{{uiLabels, uiProducts, uiNames, ')
        tag = re.sub(
            r"^<(member-identities|order-call-contact)\b",
            r'<\1 ui-labels="{{uiLabels}}" ui-products="{{uiProducts}}" ui-names="{{uiNames}}"',
            tag,
        )
        return re.sub(r"^<launch-popup\b", '<launch-popup ui-language="{{uiLanguage}}"', tag)

    parts = []
    last = 0
    for m in re.finditer(
        r"""<!--[\s\S]*?-->|</?[A-Za-z][\w-]*(?:[^"'>]|"[^"]*"|'[^']*')*>""", src
    ):
        parts.extend([value(src[last : m.start()], path), tag(m)])
        last = m.end()
    parts.append(value(src[last:], path))
    out = "".join(parts)
    if path.parent.name in scoped_keys:
        # Include static copy and both branches of dynamic WXML expressions.
        for expr in re.findall(r"{{(.*?)}}", out, re.S):
            for key in re.findall(r"'([^']*)'", expr):
                if cjk.search(key):
                    scoped_keys[path.parent.name].add(key)
    if "i." not in out:
        return
    # Includes share the calling page scope. Named templates need an explicit import.
    foreign = "localized.wxml"
    module = '<wxs module="i" src="../../utils/language-view.wxs"/>\n'
    definitions = list(
        re.finditer(r'<template name="([^"]+)">[\s\S]*?</template>', src)
    )
    for match in definitions:
        name = match[1]
        out = out.replace('name="' + name + '"', 'name="intl_' + name + '"').replace(
            'is="' + name + '"', 'is="intl_' + name + '"'
        )
    first = definitions[0].start() if definitions else len(src)
    # Both checked-in views come from the same default markup. WeChat can open the
    # checkout directly and Chinese launches do not send a dictionary across setData.
    head = module + ('<import src="./localized.wxml"/>\n' if definitions else "")
    cond = (
        "uiLabels"
        if "components" in path.parts
        else "uiLanguage && uiLanguage !== 'zh'"
    )
    wrapper = (
        head
        + '<block wx:if="{{'
        + cond
        + '}}"><include src="./localized.wxml"/></block>\n<block wx:else>\n'
        + marker
        + src[:first]
        + end
        + "\n</block>"
        + src[first:]
    )
    if not wrapper.endswith("\n"):
        wrapper += "\n"
    for target, content in (
        (path, wrapper),
        (
            path.with_name(foreign),
            "<!-- Generated by scripts/sync-miniprogram-language-views.py -->\n"
            + (module if definitions else "")
            + out,
        ),
    ):
        write_generated(target, content)


for path in [*root.glob("pages/*/index.wxml"), *root.glob("components/*/index.wxml")]:
    if path.parent.name not in ("language-picker", "state-panel"):
        render(path)

write_generated(root / "utils/language-view-keys.js", "// Generated by scripts/sync-miniprogram-language-views.py\nmodule.exports = " + json.dumps({name: sorted(keys) for name, keys in scoped_keys.items()}, ensure_ascii=False, indent=2) + "\n")
