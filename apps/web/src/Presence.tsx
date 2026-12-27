import type { PresenceState } from './presence';

/** CSS-native, luminous miniature. No network, generated images or false
 * listening/progress indicators; the state is supplied by the real app. */
export function Presence({state}:{state:PresenceState}){
  return <div className="presence" data-phase={state.phase} aria-hidden="true">
    <div className="orb-aura"/>
    <div className="orb-shell"><div className="orb-core"/><div className="orb-filament orb-filament-a"/><div className="orb-filament orb-filament-b"/><div className="orb-specular"/></div>
    <span className="orb-ring"/>
  </div>;
}
