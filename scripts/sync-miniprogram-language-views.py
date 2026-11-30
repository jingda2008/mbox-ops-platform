from pathlib import Path
import re, sys

root = Path(__file__).resolve().parents[1] / "miniprogram"
cjk = re.compile("[\u3400-\u9fff]")


def literal(s):
    if not cjk.search(s):
        return s
    k = s.strip()
    return (
        s[: len(s) - len(s.lstrip())]
        + "{{i.t(uiLabels, '"
        + k.replace("\\", "\\\\").replace("'", "\\'")
        + "')}}"
        + s[len(s.rstrip()) :]
    )


def binding(s, path):
    e = s[2:-2].strip()
    # Keep the count numeric and label it once in each language.
    e = e.replace("(visibleProducts.length + visibleTickets.length) + ' 款'", "i.t(uiLabels, '菜单项目数') + ' ' + (visibleProducts.length + visibleTickets.length)")
    m = re.fullmatch(r"(item|option|line|product|detailProduct)\.name", e)
    if m and path.parent.name in ["order", "account", "launch-popup"]:
        v = m[1]
        return "{{i.product(uiProducts, uiNames, uiLabels, " + v + ")}}"
    if e == "product.componentsText":
        return "{{i.parts(uiProducts, uiNames, uiLabels, product.components, product.componentsText)}}"
    if e == "item.productName":
        return "{{i.product(uiProducts, uiNames, uiLabels, {productId:item.productId, name:item.productName})}}"
    if e == "unit.label":
        return "{{i.choices(uiNames, unit.label)}}"
    if "item.includedText || item.description" in e:
        e = e.replace(
            "item.includedText",
            "i.parts(uiProducts, uiNames, uiLabels, item.bundleComponents, item.includedText)",
        )
    if e == "detailProduct.includedText":
        return "{{i.parts(uiProducts, uiNames, uiLabels, detailProduct.bundleComponents, detailProduct.includedText)}}"
    if cjk.search(e) or re.search(
        r"(?:[Tt]ext|[Ll]abel|[Tt]itle|[Ss]tatus|[Mm]essage|[Ee]rror|[Hh]int|[Rr]eason|[Ss]ubject|[Kk]icker|[Aa]ction|[Dd]escription|taste|item\.name|[Ss]ummary|[Ee]yebrow|[Hh]eading|[Ss]ubtitle|[Cc]opy|[Ss]tate)$",
        e,
    ):
        if " + " in e:
            e = re.sub(
                r"'([^']*[\u3400-\u9fff][^']*)'(?=\s*\+)",
                lambda m: "i.t(uiLabels, " + m[0] + ")",
                e,
            )
        return "{{i.t(uiLabels, " + e + ")}}"
    return s


def value(s, path):
    return "".join(
        binding(p, path) if p.startswith("{{") else literal(p)
        for p in re.split(r"({{[\s\S]*?}})", s)
    )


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
            r"^<(member-identities|launch-popup|order-call-contact)\b",
            r'<\1 ui-labels="{{uiLabels}}" ui-products="{{uiProducts}}" ui-names="{{uiNames}}"',
            tag,
        )
        return tag

    parts = []
    last = 0
    for m in re.finditer(
        r"""<!--[\s\S]*?-->|</?[A-Za-z][\w-]*(?:[^"'>]|"[^"]*"|'[^']*')*>""", src
    ):
        parts.extend([value(src[last : m.start()], path), tag(m)])
        last = m.end()
    parts.append(value(src[last:], path))
    out = "".join(parts)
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
        if "--check" in sys.argv:
            if not target.exists() or target.read_text() != content:
                sys.exit("Stale language view: " + str(target))
        else:
            target.write_text(content)


for path in [*root.glob("pages/*/index.wxml"), *root.glob("components/*/index.wxml")]:
    if path.parent.name not in ("language-picker", "state-panel"):
        render(path)
