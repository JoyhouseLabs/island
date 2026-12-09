import type { PoolClient } from "@island/database";

export async function availableCredits(client: PoolClient, userId: string) {
  const { rows } = await client.query<{ balance: number }>(
    `SELECT COALESCE((SELECT credits FROM credit_wallets WHERE user_id=$1),0)
       - COALESCE((SELECT sum(price)::int FROM voice_chat_turns
         WHERE user_id=$1 AND state='processing' AND hold_until>now()),0) AS balance`,
    [userId],
  );
  return rows[0]!.balance;
}
