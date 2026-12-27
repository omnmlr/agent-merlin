/** A bounded presentation-only command. Never forwards to Core or an agent. */
export type ChristmasIntent = 'on'|'off';
export function christmasIntent(input:string):ChristmasIntent|null {
  if(input.length>180||/[?\n\r]/.test(input))return null;
  const words=input.toLowerCase().trim().replace(/[.!]+$/,'').replace(/[’]/g,"'").replace(/\s+/g,' ');
  const text=words.replace(/^(?:hey )?merlin[, ]+/, '').replace(/^please /,'').replace(/,? please$/,'');
  if(/^(?:christmas mode|(?:enable|activate|start|enter) christmas mode|(?:turn|switch) on (?:the )?christmas (?:lights|mode)|(?:turn|switch) (?:the )?christmas (?:lights|mode) on|let's celebrate christmas|celebrate christmas|put on (?:your |the |an? )?(?:ugly )?christmas sweater|decorate (?:for christmas|the canvas for christmas))$/.test(text))return 'on';
  if(/^(?:(?:disable|deactivate|exit|end|stop) christmas mode|(?:turn|switch) off (?:the )?christmas (?:lights|mode)|(?:turn|switch) (?:the )?christmas (?:lights|mode) off|take off (?:your |the )?(?:ugly )?christmas sweater|(?:restore|return to|back to) (?:the )?(?:default|normal)(?: mode| canvas| theme)?)$/.test(text))return 'off';
  return null;
}
