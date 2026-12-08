import type { IntentProfile } from '../shared/evidence';

/**
 * Intent classification for the user's note (Magic MD section 1.2).
 *
 * Pure keyword rules, applied in a fixed priority order so the result
 * is deterministic: BUILD and DEBUG state an action or a problem and
 * outrank topical profiles; DATA outranks LEARN (a question about
 * where data comes from wants the data flow, with teaching around it);
 * UI-DESIGN outranks FUNCTIONALITY (a styling question that happens to
 * say "work" is still a styling question); FUNCTIONALITY is the
 * "how does it work" home. An empty (or whitespace-only) note is
 * DEFAULT: the full component analysis.
 *
 * Profiles re-weight the MD's sections; they never delete any.
 */

interface IntentRule {
  profile: Exclude<IntentProfile, 'DEFAULT'>;
  keywords: string[];
}

const RULES: IntentRule[] = [
  {
    profile: 'BUILD',
    keywords: [
      'build',
      'clone',
      'rebuild',
      'recreate',
      're-create',
      'implement',
      'add to my project',
      'add it to',
      'make this',
      'copy this',
    ],
  },
  {
    profile: 'DEBUG',
    keywords: [
      'bug',
      'broken',
      'failing',
      'failed',
      'failure',
      'error',
      'not working',
      "doesn't work",
      'doesnt work',
      'fix it',
      'wrong with',
    ],
  },
  {
    profile: 'DATA',
    keywords: [
      'api',
      'data',
      'where does',
      'where is',
      'endpoint',
      'fetch',
      'database',
      'come from',
      'comes from',
      'stored',
    ],
  },
  {
    profile: 'LEARN',
    keywords: [
      'explain',
      'teach',
      'learn',
      'what is',
      "what's",
      'algorithm',
      'meaning',
      'understand',
    ],
  },
  {
    profile: 'UI-DESIGN',
    keywords: [
      'style',
      'styling',
      'look',
      'layout',
      'design',
      'animation',
      'animate',
      'css',
      'color',
      'colour',
      'font',
      'spacing',
      'looks',
    ],
  },
  {
    profile: 'FUNCTIONALITY',
    keywords: [
      'how does',
      'how do',
      'how it works',
      'how this works',
      'work',
      'function',
      'logic',
      'behaviour',
      'behavior',
      'behind',
      'happen',
    ],
  },
];

/**
 * Whole-word match (v0.7.0): substring matching let "api" fire inside
 * "rapid", "work" inside "network" and "look" inside "lookup", so
 * notes landed in the wrong profile. Keywords now match on word
 * boundaries; the stem forms (works, building, styled) are allowed by
 * an optional plain suffix.
 */
function keywordPattern(keyword: string): RegExp {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}(s|es|ed|ing|er|ers)?($|[^a-z0-9])`);
}

export function classifyIntent(note: string): IntentProfile {
  const text = note.trim().toLowerCase();
  if (text === '') return 'DEFAULT';
  for (const rule of RULES) {
    if (rule.keywords.some((keyword) => keywordPattern(keyword).test(text))) {
      return rule.profile;
    }
  }
  return 'FUNCTIONALITY';
}
