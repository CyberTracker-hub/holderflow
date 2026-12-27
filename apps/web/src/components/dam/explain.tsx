import Link from "next/link";

/** The three things a first-time reader should be able to answer after one visit. */
export function ThreeAnswers() {
  const items: Array<[string, React.ReactNode]> = [
    [
      "Who receives the fees?",
      <>
        Of the creator fees a new DAM launch covers, 80% go to the token's own dam and 20% to <Link href="/big-dam" className="font-semibold underline underline-offset-4">The Big DAM</Link>. Pump pays both directly. A token from before DAM keeps the split it locked, shown with its real figures.
      </>,
    ],
    [
      "What has the dam built?",
      <>Each log on a dam is LP that this dam deposited and then locked for good, with proof. Buybacks, burns, liquidity that is not locked yet and the Reservoir are listed separately and never drawn as logs.</>,
    ],
    [
      "Where can I verify it?",
      <>Every event has a build receipt: amounts, time, status, program and mint, and the transaction for anything that happened on a chain. Press any log, or open the Receipts tab of a dam.</>,
    ],
  ];
  return (
    <section className="grid gap-x-10 gap-y-8 pt-16 md:grid-cols-3" aria-label="Three questions">
      {items.map(([question, answer]) => (
        <div key={question} className="border-t-2 border-pine pt-4">
          <h2 className="text-2xl">{question}</h2>
          <p className="mt-2 max-w-[44ch] text-muted">{answer}</p>
        </div>
      ))}
    </section>
  );
}
