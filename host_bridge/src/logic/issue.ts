/** A problem found while parsing text typed on Telegram; always says what is wrong and what to do. */
export interface LogicIssue {
  code: string;
  message_vi: string;
  action_vi: string;
}
