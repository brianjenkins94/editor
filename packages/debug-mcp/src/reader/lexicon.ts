// Single words from Simone Teufel's argumentative zoning lexicon, as AllenAI's SciCite publishes it under Apache 2.0.
// SOURCE: https://github.com/allenai/scicite/blob/b33a8cd0df5743c9d483b1d0fdce8ec62bc8f135/scicite/resources/lexicons.py

// Its PROBLEM.
export const PROBLEM_VERBS = "abound aggravate arise contradict damage degrade degenerate fail force hinder impair impede inhibit misclassify misjudge mistake misuse neglect obscure overestimate over-estimate overfit over-fit overgeneralize over-generalize overgeneralise over-generalise overgenerate over-generate overlook pose plague preclude prevent remain restrain spoil threaten thwart underestimate under-estimate undergenerate under-generate violate waste worsen".split(" ");
// Its PROBLEM_NOUN.
export const PROBLEM_NOUNS = "caveat challenge complication contradiction damage danger deadlock defect detriment difficulty dilemma disadvantage disregard doubt downside drawback error failure fault foil flaw handicap hindrance hurdle ill inflexibility impediment imperfection intractability inefficiency inadequacy inability lapse limitation malheur mishap mischance mistake obstacle oversight pitfall problem shortcoming threat trouble vulnerability absence dearth deprivation lack loss fraught proliferation spate".split(" ");
// Its RESEARCH and COMPARISON.
export const CHECKING_VERBS = "apply analyze analyse build calculate categorize categorise characterize characterise choose check classify collect compose compute conduct confirm construct count define delineate design detect determine equate estimate examine expect formalize formalise formulate gather identify implement indicate inspect integrate interpret investigate isolate maximize maximise measure minimize minimise observe predict realize realise reconfirm revalidate simulate select specify test verify compare compete evaluate".split(" ");
// Its NEGATION, without the words for a small amount (less, least, little, few), and without its contractions, which all end in n't.
export const NEGATION = "no not nor non neither none never cannot nothing nobody scant scarcely rarely hardly rare unlikely".split(" ");
