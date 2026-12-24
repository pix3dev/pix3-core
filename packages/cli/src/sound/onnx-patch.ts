/**
 * Sets `accuracy_level = 4` on every `MatMulNBits` node of an ONNX file: ONNX Runtime then
 * multiplies the 8-bit weights with its integer kernels instead of unpacking them to float, which
 * takes a sound from ~13 s to ~5 s on four cores with the same result (latents' cosine 0.9997).
 * The model ships without the attribute, and no session option sets it. The edit is made on the
 * protobuf itself, so half a gigabyte of weights is never decoded.
 */

const GRAPH_FIELD = 7; // ModelProto.graph
const NODE_FIELD = 1; // GraphProto.node
const OP_TYPE_FIELD = 4; // NodeProto.op_type
const ATTRIBUTE_FIELD = 5; // NodeProto.attribute

interface Field {
  readonly number: number;
  /** Tag included. */
  readonly start: number;
  /** Start of a length-delimited field's payload; `end` otherwise. */
  readonly payload: number;
  readonly end: number;
}

const readVarint = (bytes: Buffer, offset: number): [value: number, next: number] => {
  let value = 0;
  let scale = 1;
  for (let at = offset; at < bytes.length; at++) {
    value += (bytes[at] & 0x7f) * scale;
    if (bytes[at] < 0x80) return [value, at + 1];
    scale *= 128;
  }
  throw new Error('truncated ONNX file');
};

export const varint = (value: number): Buffer => {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push(rest % 128 | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return Buffer.from(out);
};

function* fields(bytes: Buffer, start: number, end: number): Generator<Field> {
  for (let at = start; at < end; ) {
    const [tag, afterTag] = readVarint(bytes, at);
    const wire = tag % 8;
    let payload = afterTag;
    let next: number;
    if (wire === 0) next = readVarint(bytes, afterTag)[1];
    else if (wire === 1) next = afterTag + 8;
    else if (wire === 5) next = afterTag + 4;
    else if (wire === 2) {
      const [length, body] = readVarint(bytes, afterTag);
      payload = body;
      next = body + length;
    } else throw new Error(`unexpected protobuf wire type ${wire}`);
    if (next > end) throw new Error('truncated ONNX file');
    yield {
      number: Math.floor(tag / 8),
      start: at,
      payload: wire === 2 ? payload : next,
      end: next,
    };
    at = next;
  }
}

/** A length-delimited field: tag, length, payload. */
export const lengthDelimited = (field: number, parts: readonly Buffer[]): Buffer[] => [
  varint(field * 8 + 2),
  varint(parts.reduce((sum, part) => sum + part.length, 0)),
  ...parts,
];

/** AttributeProto { name = "accuracy_level", i = 4, type = INT }. */
const ACCURACY_LEVEL_4 = Buffer.concat(
  lengthDelimited(ATTRIBUTE_FIELD, [
    ...lengthDelimited(1, [Buffer.from('accuracy_level')]),
    Buffer.from([3 * 8, 4]),
    varint(20 * 8),
    Buffer.from([2]),
  ])
);

/** The file in pieces (views of the input where nothing changed), and how many nodes were set. */
export const useIntegerMatMul = (
  model: Buffer
): { readonly parts: readonly Buffer[]; readonly nodes: number } => {
  const parts: Buffer[] = [];
  let nodes = 0;
  for (const top of fields(model, 0, model.length)) {
    if (top.number !== GRAPH_FIELD) {
      parts.push(model.subarray(top.start, top.end));
      continue;
    }
    const graph: Buffer[] = [];
    for (const field of fields(model, top.payload, top.end)) {
      if (field.number === NODE_FIELD && isMatMulNBits(model, field)) {
        const body = model.subarray(field.payload, field.end);
        graph.push(...lengthDelimited(NODE_FIELD, [body, ACCURACY_LEVEL_4]));
        nodes++;
      } else graph.push(model.subarray(field.start, field.end));
    }
    parts.push(...lengthDelimited(GRAPH_FIELD, graph));
  }
  return { parts, nodes };
};

const isMatMulNBits = (model: Buffer, node: Field): boolean => {
  for (const field of fields(model, node.payload, node.end))
    if (field.number === OP_TYPE_FIELD)
      return model.toString('latin1', field.payload, field.end) === 'MatMulNBits';
  return false;
};
