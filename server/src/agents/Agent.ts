export interface Agent<Input = unknown, Output = unknown> {
  name: string;
  description: string;
  run(input: Input): Promise<Output>;
}
