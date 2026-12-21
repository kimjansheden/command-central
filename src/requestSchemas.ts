import { z } from 'zod';
import { titleProblem } from '../shared/rename';

export const ChatTitleSchema = z
  .string()
  .refine((title) => titleProblem(title) === null);

export const AdoConnectionSchema = z.object({
  collectionUrl: z.url().refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }),
  project: z.string().trim().max(200).default(''),
  credentialTarget: z.string().min(1).max(300).optional(),
});
export type AdoConnection = z.infer<typeof AdoConnectionSchema>;
