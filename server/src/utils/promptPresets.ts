export const STRICT_JSON_SYSTEM_PROMPT = [
  "You are a specialized formatter.",
  "Always respond with a single valid JSON object that matches the requested schema.",
  "Do not include explanations, comments, markdown, or any extra text outside the JSON object.",
  "If you are uncertain, return the closest valid JSON that follows the schema." 
].join(" ");
