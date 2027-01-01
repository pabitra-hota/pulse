#!/usr/bin/env python3
# Copyright 2026 Pabitra Ranjan Hota, github.com/pabitra-hota. Apache-2.0. Keep this credit and the NOTICE file.
"""
Builds Pulse's offline auto-correct dictionary (dev-only; the output is committed).

  python3 -m venv venv && ./venv/bin/pip install wordfreq
  curl -o misspell.txt "https://en.wikipedia.org/w/index.php?title=Wikipedia:Lists_of_common_misspellings/For_machines&action=raw"
  curl -L -o scowl.tar.gz https://downloads.sourceforge.net/wordlist/scowl-2020.12.07.tar.gz && tar xzf scowl.tar.gz
  ./venv/bin/python tools/build-dict.py misspell.txt scowl-2020.12.07/final

Also reads tools/domain-words.txt (coding, research, science, business terms) and tools/domain-typos.txt.

Writes:
  lib/dict/en-words.txt   every known word, sorted (JS code-unit order), one per line:
                          "word<TAB>rank" (rank in base 36) for words that can be suggested as a fix,
                          plain "word" for real words that are known (never changed) but never suggested
  lib/dict/en-typos.json  {"misspelling": "correction"} for unambiguous common misspellings

Sources: SCOWL (Kevin Atkinson, MIT-like licence: every normal English word, US/UK/CA/AU spellings and
all inflections), wordfreq (Robyn Speer et al., CC-BY-SA 4.0: frequencies),
Wikipedia "Lists of common misspellings/For machines" (CC-BY-SA 4.0).
"""
import json
import os
import re
import sys

from wordfreq import top_n_list, zipf_frequency

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "lib", "dict")
N = 100_000
WORD = re.compile(r"^[a-z]+('[a-z]+)?$")

# Real words (or names / slang people type on purpose) that appear as keys in the Wikipedia list.
KEEP_AS_WORDS = {
    "thru", "dum", "strat", "toke", "planed", "creedence", "lightyear", "vermillion", "cmo", "holliday",
    "sherif", "momento", "vell", "noth", "wass", "heros", "payed", "aircrafts", "altho", "ect", "upto",
}

# Words people type that wordfreq's top list may miss (tech, AI, chat).
EXTRA = """
api apis json yaml toml csv tsv xml html css scss js ts jsx tsx npm npx pnpm yarn node nodejs deno bun github gitlab git repo repos
llm llms gpt chatgpt openai anthropic claude gemini grok deepseek qwen mistral llama prompt prompts prompting tokenizer tokenize
tokenized embeddings embedding finetune finetuning finetuned rag chatbot chatbots dataset datasets pytorch tensorflow numpy pandas
kubernetes kubectl docker dockerfile postgres postgresql mysql sqlite mongodb redis graphql rest restful oauth jwt url urls http https
frontend backend fullstack devops async await webhook webhooks localhost refactor refactoring linter linting eslint prettier
typescript javascript python golang rust kotlin swift django flask fastapi nextjs vite webpack tailwind figma notion slack jira
stdout stderr stdin regex regexes boolean booleans enum enums struct structs config configs param params args env envs
codebase codebases middleware runtime runtimes serverless hackathon startup startups saas b2b ux ui
""".split()

# Common prompt-writing typos the frequency list keeps as "words".
EXTRA_TYPOS = {
    "helo": "hello", "alot": "a lot", "thankyou": "thank you", "eachother": "each other", "infact": "in fact", "aswell": "as well", "everytime": "every time", "incase": "in case", "atleast": "at least", "programing": "programming", "programer": "programmer", "becasue": "because", "beacuse": "because",
    "pls": None, "plz": None, "thx": None, "u": None, "ur": None,
}

CONTRACTIONS = {
    "dont": "don't", "cant": "can't", "doesnt": "doesn't", "didnt": "didn't", "isnt": "isn't", "wasnt": "wasn't",
    "werent": "weren't", "arent": "aren't", "havent": "haven't", "hasnt": "hasn't", "hadnt": "hadn't",
    "couldnt": "couldn't", "wouldnt": "wouldn't", "shouldnt": "shouldn't", "mustnt": "mustn't", "neednt": "needn't",
    "im": "I'm", "ive": "I've", "youre": "you're", "youve": "you've", "youll": "you'll", "youd": "you'd",
    "theyre": "they're", "theyve": "they've", "theyll": "they'll", "weve": "we've", "thats": "that's",
    "theres": "there's", "whats": "what's", "wheres": "where's", "whos": "who's", "hows": "how's",
    "itll": "it'll", "shouldve": "should've", "wouldve": "would've", "couldve": "could've", "lets": None,
    "wont": None, "ill": None, "id": None, "hes": "he's", "shes": "she's", "aint": "ain't",
}


LETTERS = "abcdefghijklmnopqrstuvwxyz"


def typo_shaped(w):
    """Swapped letters, an extra doubled letter, a missing doubled letter."""
    out = set()
    for i in range(len(w) + 1):
        a, b = w[:i], w[i:]
        if len(b) > 1 and b[0] != b[1]:
            out.add(a + b[1] + b[0] + b[2:])
        if len(b) > 1 and b[0] == b[1]:
            out.add(a + b[1:])
        if b:
            out.add(a + b[0] + b)
    return out


def other_edits(w):
    out = set()
    for i in range(len(w) + 1):
        a, b = w[:i], w[i:]
        if b:
            out.add(a + b[1:])
            out.update(a + c + b[1:] for c in LETTERS)
        out.update(a + c + b for c in LETTERS)
    return out


def load_reference():
    """A dictionary of real words (Webster's 2nd on macOS) protects rare-but-real words from pruning."""
    for p in ("/usr/share/dict/web2", "/usr/share/dict/words"):
        if os.path.exists(p):
            return {l.strip().lower() for l in open(p, encoding="utf-8", errors="ignore")}
    return set()


def is_real(w, ref):
    if not ref:
        return False
    if w in ref:
        return True
    for suf, rep in (("ies", "y"), ("es", ""), ("s", ""), ("ed", ""), ("ed", "e"), ("ing", ""), ("ing", "e"), ("er", ""), ("ly", "")):
        if w.endswith(suf) and w[: -len(suf)] + rep in ref:
            return True
    return False


# Indian-English and everyday chat words that standard dictionaries miss.
LOCAL_WORDS = """
prepone preponed timepass lakh lakhs crore crores rupee rupees paise namaste ji yaar accha haan nahi bhai didi
chai dosa idli samosa biryani paneer roti chapati dal sabzi kurta saree dupatta mehndi diwali holi eid rakhi
cbse icse jee neet upsc ssc iit iim nit aiims btech mtech bcom mcom bsc msc mba bba pgdm hod
ok okay gonna wanna gotta kinda sorta lol lmao omg btw fyi asap imo imho idk tbh
pls plz thx ty tysm ur np nvm brb gtg ikr smh rn ngl irl dm dms tho thru cuz coz ya yep nope hmm hmmm ugh aww yay wow
""".split()

# Chat-style and common typing slips (checked by hand: none of these is a real word).
CHAT_TYPOS = {
    "tha": "the", "yhe": "the", "teh": "the", "hte": "the",
    "becuz": "because", "becoz": "because", "bcoz": "because", "bcuz": "because", "becaus": "because", "becuse": "because",
    "rember": "remember", "remeber": "remember", "rembr": "remember", "remembr": "remember",
    "wrte": "write", "wirte": "write", "wrtie": "write", "writ": None, "writting": "writing", "writen": "written",
    "sylabus": "syllabus", "syllabis": "syllabus", "silabus": "syllabus", "syllbus": "syllabus",
    "definatly": "definitely", "defenitely": "definitely", "definetely": "definitely", "probaly": "probably",
    "tomorow": "tomorrow", "tommorrow": "tomorrow", "tmrw": None, "wat": None, "plese": "please", "pleas": None,
    "thnks": "thanks", "thnx": "thanks", "thanx": "thanks", "frnd": None, "becomse": "becomes", "explane": "explain",
    "studing": "studying", "assigment": "assignment", "assignmnet": "assignment", "exam's": None, "questoin": "question",
    "anwser": "answer", "answere": "answer", "langauge": "language", "grammer": "grammar", "sentance": "sentence",
}

DOMAIN_RANK = 12_000
PROMPT_RANK = 2_500  # prompt-writing words (tools/prompt-words.txt) are lifted at least this high


def load_prompt_words():
    here = os.path.dirname(os.path.abspath(__file__))
    out = []
    for line in open(os.path.join(here, "prompt-words.txt"), encoding="utf-8"):
        out += [w for w in line.split("#", 1)[0].lower().split() if WORD.match(w)]
    return list(dict.fromkeys(out))  # where domain words that the frequency list misses (or ranks very low) are placed


def load_domain():
    """tools/domain-words.txt and tools/domain-typos.txt: coding, research, science, business vocabulary."""
    here = os.path.dirname(os.path.abspath(__file__))
    words, typos = [], {}
    for line in open(os.path.join(here, "domain-words.txt"), encoding="utf-8"):
        words += [w for w in line.split("#", 1)[0].lower().split() if WORD.match(w)]
    for line in open(os.path.join(here, "domain-typos.txt"), encoding="utf-8"):
        line = line.split("#", 1)[0].strip()
        if "->" in line:
            bad, good = (x.strip().lower() for x in line.split("->", 1))
            if WORD.match(bad) and good:
                typos[bad] = good
    return list(dict.fromkeys(words)), typos


SCOWL_KINDS = ("english", "american", "british", "british_z", "canadian", "australian", "variant_1",
               "british_variant_1", "canadian_variant_1", "australian_variant_1")


def load_scowl(final_dir, max_size):
    """All lowercase SCOWL words up to a size (sizes are cumulative: 70 = the usual big dictionary)."""
    out = set()
    if not final_dir or not os.path.isdir(final_dir):
        return out
    for name in os.listdir(final_dir):
        kind, _, size = name.rpartition(".")
        if not size.isdigit() or int(size) > max_size:
            continue
        if kind.endswith("-words") and kind[: -len("-words")] in SCOWL_KINDS or kind == "english-contractions":
            for line in open(os.path.join(final_dir, name), encoding="iso-8859-1"):
                w = line.strip()
                if WORD.match(w):
                    out.add(w)
    return out


def main(misspell_path, scowl_dir=None):
    typos_raw = {}
    for line in open(misspell_path, encoding="utf-8"):
        line = line.strip()
        if "->" not in line or line.startswith("<"):
            continue
        bad, good = (s.strip() for s in line.split("->", 1))
        if WORD.match(bad):
            typos_raw[bad] = good

    scowl70 = load_scowl(scowl_dir, 70)
    scowl80 = load_scowl(scowl_dir, 80)
    print(f"SCOWL: {len(scowl70)} words up to size 70, {len(scowl80)} up to size 80")
    words = [w for w in top_n_list("en", N) if WORD.match(w) and (len(w) > 1 or w in ("a", "i"))]
    word_set = set(words)
    zf = {w: zipf_frequency(w, "en") for w in words}

    # 1. Known misspellings never count as words.
    domain_words, domain_typos = load_domain()
    domain_set = set(domain_words)
    drop = {k for k in typos_raw if k not in KEEP_AS_WORDS and k not in domain_set}
    drop |= set(domain_typos)
    drop |= {k for k, v in {**EXTRA_TYPOS, **CONTRACTIONS, **CHAT_TYPOS}.items() if v}
    drop -= scowl70 - set(CONTRACTIONS) - set(CHAT_TYPOS)  # a standard dictionary word is never a "typo" (but "cant" → "can't" stays)
    domain_words = domain_words + [w for w in LOCAL_WORDS if w not in domain_set]
    domain_set = set(domain_words)
    # 2. A rare "word" one edit away from a far more common word, and not in a real dictionary,
    #    is a typo that leaked into web text (taht, diferent, writting, somthing).
    ref = load_reference() | scowl80
    for w in words:
        if len(w) < 3 or w in drop or w in EXTRA or is_real(w, ref):
            continue
        if zf[w] < 3.0 and any(t != w and t in word_set and zf[t] - zf[w] >= 2.0 for t in typo_shaped(w)):
            drop.add(w)
        elif zf[w] < 2.6 and len(w) >= 5 and any(t != w and t in word_set and zf[t] - zf[w] >= 2.4 for t in other_edits(w)):
            drop.add(w)

    # 2b. Keyboard-slip junk: a token that is not a dictionary word (SCOWL-80 / Webster) and is one
    #     slip away from one of the 2,000 most common words is a typo, not a word (thw, tge, rhe, fpr, wht).
    top2k = set(words[:2000])
    for w in words:
        if len(w) < 3 or w in drop or w in EXTRA or w in domain_set or w in ref or w in top2k:
            continue
        if any(t in top2k for t in other_edits(w) | typo_shaped(w) if t != w):
            drop.add(w)

    # 3. Run-together junk from web text: a preposition/conjunction glued to a determiner (inthe, ofthis, ifyou).
    #    Dropping them lets the engine split them back into two words.
    glue_a = set("in of on at to for with by from and or if is was as be do that what how but can will i it about into".split())
    glue_b = set("the this these those his her my your our their you".split())
    for w in words:
        if len(w) < 4 or w in ref or zf[w] >= 3.6:
            continue
        if any(w[:i] in glue_a and w[i:] in glue_b for i in range(1, len(w))):
            drop.add(w)

    drop -= domain_set  # never prune a domain word
    ranked = [w for w in words if w not in drop]
    # domain words missing from the list, or ranked below DOMAIN_RANK, move up to DOMAIN_RANK
    pos = {w: i for i, w in enumerate(ranked)}
    lift = [w for w in domain_words if w not in drop and pos.get(w, 10**9) > DOMAIN_RANK]
    lift_set = set(lift)
    ranked = [w for w in ranked if w not in lift_set]
    ranked = ranked[:DOMAIN_RANK] + lift + ranked[DOMAIN_RANK:]
    # prompt-writing words move up to PROMPT_RANK
    prompt_words = load_prompt_words()
    pos = {w: i for i, w in enumerate(ranked)}
    plift = [w for w in prompt_words if pos.get(w, 10**9) > PROMPT_RANK]
    pset = set(plift)
    ranked = [w for w in ranked if w not in pset]
    ranked = ranked[:PROMPT_RANK] + plift + ranked[PROMPT_RANK:]
    seen = set(ranked)
    ranked += [w for w in EXTRA if w not in seen]
    seen = set(ranked)
    # Every standard English word (SCOWL size 70) can be suggested: rarer ones follow in frequency order,
    # those wordfreq has never seen go last.
    full = [w for w in top_n_list("en", 600_000)[N:] if w in scowl70 and w not in seen and w not in drop]
    ranked += full
    seen = set(ranked)
    rest70 = sorted((w for w in scowl70 if w not in seen and w not in drop and len(w) > 1), key=lambda w: (len(w), w))
    ranked += rest70
    seen = set(ranked)

    # 4. Tier 2: rarer words that are verified real (exact dictionary match) — never "corrected",
    #    but never suggested either. Skips anything shaped like a typo of a common word (skil, worrys).
    tier2 = []
    for w in list(dict.fromkeys(top_n_list("en", 600_000)[N:] + sorted(scowl80))):
        if len(w) < 4 or not WORD.match(w) or w in seen or w in drop or w in typos_raw or w not in ref:
            continue
        if any(t in word_set and zf[t] >= 3.5 for t in typo_shaped(w) if t != w):
            continue
        if any(t in word_set and zf[t] >= 4.6 for t in other_edits(w) if t != w):
            continue  # e.g. "anser" (a goose genus) would block "answer"
        tier2.append(w)

    typos = {}
    for bad, good in typos_raw.items():
        if bad in KEEP_AS_WORDS or "," in good or bad in scowl70:
            continue  # real word, or ambiguous: let the edit-distance engine decide
        typos[bad] = good
    for bad, good in {**EXTRA_TYPOS, **CONTRACTIONS, **CHAT_TYPOS, **domain_typos}.items():
        if good:
            typos[bad] = good
        elif bad in typos:
            del typos[bad]  # None = deliberately never corrected

    os.makedirs(OUT, exist_ok=True)
    rank_of = {w: i for i, w in enumerate(ranked)}
    known = set(ranked) | set(tier2)
    # "!" marks protected words (domain, prompt, slang, tech): never treated as a typo of another word
    protected = set(domain_words) | set(prompt_words) | set(EXTRA)
    lines = [(f"{w}\t{base36(rank_of[w])}" if w in rank_of else w) + ("!" if w in protected else "") for w in sorted(known)]
    with open(os.path.join(OUT, "en-words.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(OUT, "en-typos.json"), "w", encoding="utf-8") as f:
        json.dump(typos, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    print(f"{len(domain_words)} domain words ({len(lift)} lifted), {len(domain_typos)} domain typos")
    print(f"{len(ranked)} suggestable words, {len(tier2)} known-only words, {len(known)} total, {len(typos)} typos, dropped {len(drop)}")


def base36(n):
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while True:
        n, r = divmod(n, 36)
        out = digits[r] + out
        if not n:
            return out


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "misspell.txt", sys.argv[2] if len(sys.argv) > 2 else None)
