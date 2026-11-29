/** The registered source and exact file version shown as current in the proposal diff. */
export type SkillEditBasis = { source: string; current: string; fingerprint: string }

export type SkillEditProposal = SkillEditBasis & { proposed: string }

export const STALE_SKILL_EDIT = 'The skill file changed after this diff was prepared. Press Enter to prepare and review a fresh diff.'
