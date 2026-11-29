/** The acknowledgement text every acceptance posts: one short sentence, in the source's language. */
import { z } from 'zod'
import { IM_WORDS, wordCount } from '../../infra/text.ts'

/** Human-facing acknowledgement text, constrained to `IM_WORDS` regardless of which channel it is posted to. */
export const AcknowledgementSchema = z.string().trim().min(1)
  .refine(text => wordCount(text) <= IM_WORDS, `An acknowledgement has at most ${IM_WORDS} words (Chinese uses word segmentation); write one short sentence.`)
