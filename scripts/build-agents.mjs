import { readFile, writeFile } from 'node:fs/promises';

// AGENTS.md is SKILL.md for agents that have no notion of a skill: the same
// instructions, minus the frontmatter. Generated, because the two copies
// drifted apart when they were maintained by hand.
const HEADER = `# web-review — instructions for coding agents

This file is the harness-agnostic version of \`SKILL.md\`. Copy it into your
agent's instruction file (\`AGENTS.md\`, \`.cursorrules\`, a system prompt) or point
your agent at it.
`;

const skill = await readFile('SKILL.md', 'utf8');
const body = /^---\n[\s\S]*?\n---\n\s*# web-review\n([\s\S]*)$/.exec(skill)?.[1];
if (!body) throw new Error('SKILL.md does not start with frontmatter and a "# web-review" title');

await writeFile('AGENTS.md', HEADER + body);

console.log('built AGENTS.md');
