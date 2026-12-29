import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { readTextOrNull, writeAtomic } from '../fs-util.ts';

/**
 * From the listener in the lab to an agent that waits on the command line (`pix3 sound list
 * --wait`, `pix3 voice list --wait`): each of the two lists has a waiting agent of its own.
 */

/** Comments by the id of what they are about. */
export type Comments = readonly (readonly [id: string, comment: string])[];
export type CommentedList = 'sounds' | 'voices';

const fileOf = (root: string, list: CommentedList, name: string): string =>
  join(root, '.pix3', list, name);

/** A waiting agent says so here every second. */
const waitingFile = (root: string, list: CommentedList): string =>
  fileOf(root, list, 'agent-waiting');
const WAITING_FRESH_MS = 5000;

export const isAgentWaiting = (root: string, list: CommentedList): boolean => {
  const stat = statSync(waitingFile(root, list), { throwIfNoEntry: false });
  return stat !== undefined && Date.now() - stat.mtimeMs < WAITING_FRESH_MS;
};

/** The comments a waiting agent was given, by id. */
const givenFile = (root: string, list: CommentedList): string =>
  fileOf(root, list, 'agent-given.json');

const readGiven = (root: string, list: CommentedList): Record<string, string> => {
  const text = readTextOrNull(givenFile(root, list));
  return text === null ? {} : (JSON.parse(text) as Record<string, string>);
};

/** Whether an agent has this comment, as it is worded now. */
export const givenComments = (
  root: string,
  list: CommentedList
): ((commented: { readonly id: string; readonly comment?: string }) => boolean) => {
  const given = readGiven(root, list);
  return ({ id, comment }) => comment !== undefined && given[id] === comment;
};

/** It gets a new comment: the same words again are news to the agent. */
export const forgetGiven = (root: string, list: CommentedList, id: string): void => {
  const given = readGiven(root, list);
  if (!Object.hasOwn(given, id)) return;
  delete given[id];
  writeAtomic(givenFile(root, list), `${JSON.stringify(given)}\n`);
};

/** Until a listener has sent something back; false when the time ran out first. */
export const waitForComment = async (
  root: string,
  list: CommentedList,
  read: (root: string) => Comments,
  timeoutMs: number
): Promise<boolean> => {
  const until = Date.now() + timeoutMs;
  try {
    for (;;) {
      const comments = read(root);
      if (comments.length > 0) {
        // Beside what was given before: this agent may be asking about one language of several.
        const given = { ...readGiven(root, list), ...Object.fromEntries(comments) };
        writeAtomic(givenFile(root, list), `${JSON.stringify(given)}\n`);
        return true;
      }
      if (Date.now() >= until) return false;
      writeAtomic(waitingFile(root, list), `${process.pid}\n`);
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, until - Date.now())));
    }
  } finally {
    rmSync(waitingFile(root, list), { force: true });
  }
};
