export type SampleBlock = { text: string; lead: string };

const exampleLead = /\b(?:for example|suppose|(?:take|consider|here(?: is|'s| are)|given)\b[^.!?]*\b(?:example|input|sample)|(?:new|different|another|second|larger|smaller|following)\s+(?:sample|example|input))\b/i;
const workedResult = /\b(?:output|results?|produces?|yields?|then displays?|look(?:s)? like|after\s+(?:applying|running|performing)|(?:shown|marked|highlighted)\s+(?:below|with))\b/i;
const earlierExample = /\b(?:same|previous|above|original|earlier)\s+(?:(?:sample|example|puzzle)\s+)?(?:sample|example|input)\b|\b(?:example|sample|input)\s+(?:from (?:before|above|part (?:1|one))|above)\b/i;

export function chooseSample(blocks: SampleBlock[], partOne?: SampleBlock[]) {
  const candidates = blocks.filter(block => block.text.trim() && !workedResult.test(block.lead));
  if (!partOne) {
    return (candidates.find(block => exampleLead.test(block.lead)) ?? candidates[0])?.text;
  }

  const prior = new Set(partOne.map(block => block.text.trimEnd()));
  return candidates.find(block =>
    exampleLead.test(block.lead) && !earlierExample.test(block.lead) && !prior.has(block.text.trimEnd())
  )?.text;
}
