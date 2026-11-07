import { createContext, useContext } from 'react';

export interface AssistantState {
  /** The open conversation, shared by the floating widget and the full-page view. */
  conversationId: string | null;
  setConversationId: (id: string | null) => void;
}

export const AssistantStateContext = createContext<AssistantState | null>(null);

export function useAssistantState(): AssistantState {
  const state = useContext(AssistantStateContext);
  if (!state) throw new Error('useAssistantState outside the app shell');
  return state;
}
