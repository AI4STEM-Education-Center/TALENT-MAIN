/** Requests from the frozen platform benchmark, so a teacher can try real cases. */
export const BENCHMARK_PROMPTS: { context: string; query: string }[] = [
  {
    context: "Friction",
    query:
      "When we flip the spinning wheel why doesn't the same trick work when the guy steps off the platform?",
  },
  {
    context: "Force diagrams",
    query:
      "Find the diagram of opposing pushes on the moving race car. I want my class to distinguish arrow directions and colors.",
  },
  {
    context: "Solving for mass",
    query:
      "Check the final mass calculation for the ball against the slide before I assign it. I think the decimal place may be wrong.",
  },
  {
    context: "Medical imaging",
    query:
      "Add an example to my diagnostic imaging unit that shows the sequence of patient scans after the hand.",
  },
  {
    context: "Right-hand rule",
    query:
      "I'm mixing up the sign when the wheel turns counterclockwise. Can I see how to use my hand to tell?",
  },
  {
    context: "Wave interference",
    query:
      "Find the laser wavelength used in a double slit lab for the interference assignment.",
  },
];
