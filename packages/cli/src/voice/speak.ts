import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addVoiceTake, VOICES_FILE, type ProjectVoice, type VoiceList } from './project-voices.ts';

/**
 * A take from the project's own command (`command` of `design/voices.json`): Pix3 knows no voice
 * service. It runs in the project's root, gets a {@link SpeakRequest} as JSON on its standard input
 * and writes a sound file (WAV, or anything ffmpeg reads) to `out`.
 */
interface SpeakRequest {
  readonly line: string;
  readonly locale: string;
  readonly text: string;
  readonly speaker: string;
  /** The speaker's entry of `speakers`, as it is there. */
  readonly voice: Readonly<Record<string, unknown>>;
  readonly manner: string;
  readonly out: string;
}

/** Of what a failed command said, this much is shown. */
const SAID = 600;

export interface Speaking {
  /** The new take's name. */
  readonly done: Promise<string>;
  /** Give up: nothing is added to the takes. */
  readonly stop: () => void;
}

const run = (
  root: string,
  command: string,
  request: SpeakRequest,
  ownGroup: boolean,
  started: (child: ChildProcess) => void
): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, {
      ...{ cwd: root, shell: true, detached: ownGroup, windowsHide: true },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    started(child);
    let said = '';
    const listen = (chunk: Buffer): void => {
      said = (said + chunk.toString('utf8')).slice(-SAID);
    };
    child.stdout.on('data', listen);
    child.stderr.on('data', listen);
    child.stdin.on('error', () => undefined); // it may not read its input
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0 && existsSync(request.out)) return resolve();
      const why = code === 0 ? `wrote no ${request.out}` : `failed (exit ${code ?? 'by a signal'})`;
      reject(new Error(`the command of ${VOICES_FILE} ${why}${said ? `:\n${said.trim()}` : ''}`));
    });
    child.stdin.end(JSON.stringify(request));
  });

/** The shell and all it started: what goes on by itself may go on costing money. */
const killTree = ({ pid }: ChildProcess): void => {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Over already.
  }
};

/** Why this line cannot be spoken now, or null. */
export const speakProblem = (list: VoiceList, voice: ProjectVoice): string | null => {
  if (!list.command)
    return `${VOICES_FILE} has no "command" that makes recordings; take one from a file instead (import)`;
  if (!voice.text) return `locales/${voice.locale}.json has no text for "${voice.key}"`;
  return null;
};

/**
 * `ownGroup`: it can be stopped by {@link Speaking.stop}. Without it the command stays in the
 * terminal's group, where Ctrl+C reaches it.
 */
export const speak = (
  root: string,
  list: VoiceList,
  voice: ProjectVoice,
  ownGroup = false
): Speaking => {
  let child: ChildProcess | null = null;
  let stopped = false;
  const work = async (): Promise<string> => {
    const problem = speakProblem(list, voice);
    if (problem) throw new Error(problem);
    const temp = mkdtempSync(join(tmpdir(), 'pix3-voice-'));
    const out = join(temp, 'take.wav');
    const { key: line, locale, text, speaker, manner } = voice;
    try {
      await run(
        root,
        list.command ?? '',
        {
          ...{ line, locale, text, speaker, manner, out },
          voice: Object.hasOwn(list.speakers, speaker) ? list.speakers[speaker] : {},
        },
        ownGroup && process.platform !== 'win32',
        started => {
          child = started;
          if (stopped) killTree(started);
        }
      );
      if (stopped) throw new Error('stopped');
      return addVoiceTake(root, voice, out, 'command');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  };
  return {
    done: work(),
    stop: () => {
      stopped = true;
      if (child) killTree(child);
    },
  };
};
