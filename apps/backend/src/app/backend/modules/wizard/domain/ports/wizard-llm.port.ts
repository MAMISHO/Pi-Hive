import { WizardMessage } from '../models/wizard-chat.interface.js';

export const WIZARD_LLM_PORT = 'WIZARD_LLM_PORT';

export interface IWizardLlmPort {
  chat(messages: WizardMessage[], systemPrompt?: string): Promise<string>;
}
