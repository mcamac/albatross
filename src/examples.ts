import dustyShedProgram from "../examples/dusty-shed.alb" with { type: "text" };
import dustyShedInput from "../examples/dusty-shed.txt" with { type: "text" };

export const examples = {
  dusty: { source: dustyShedProgram.trim(), input: dustyShedInput.trim() },
  average: { source: "input | ints | (sum, len) | div", input: "2\n4\n9" },
  slots: { source: "3 | take([9, 7, 5, 3], _)", input: "" },
};
