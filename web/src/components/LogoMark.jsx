// The Musilient logo (web/public/favicon.svg), inline: the black parts take
// the text colour (currentColor), so it reads on any theme.
import React from 'react';

export default function LogoMark({ size = 56 }) {
  return (
    <svg viewBox="57 18 1130 1130" width={size} height={size} aria-hidden="true">
    <path d="M131.9 793.4A219 219 0 0 1 372.5 479.8" fill="none" stroke="currentColor" strokeWidth="64" strokeLinecap="butt"/>
    <path d="M381.1 506.6A245 245 0 1 1 870.9 506.6" fill="none" stroke="#0167C6" strokeWidth="63" strokeLinecap="round"/>
    <path d="M881.5 497.4A222 222 0 0 1 1141.7 727.6" fill="none" stroke="#0167C6" strokeWidth="64" strokeLinecap="butt"/>
    <path d="M1130.3 747.7A137 137 0 0 1 980.9 925.7" fill="none" stroke="#777575" strokeWidth="36" strokeLinecap="round"/>
    <line x1="174" y1="724.5" x2="174" y2="782.5" stroke="currentColor" strokeWidth="47" strokeLinecap="round"/>
    <line x1="244" y1="697.5" x2="244" y2="800.5" stroke="currentColor" strokeWidth="55" strokeLinecap="round"/>
    <line x1="320" y1="659.5" x2="320" y2="857.5" stroke="currentColor" strokeWidth="55" strokeLinecap="round"/>
    <line x1="397" y1="602.5" x2="397" y2="800.5" stroke="currentColor" strokeWidth="55" strokeLinecap="round"/>
    <line x1="473" y1="548.5" x2="473" y2="713.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="549" y1="471.5" x2="549" y2="689.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="627" y1="367.5" x2="627" y2="781.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="704" y1="471.5" x2="704" y2="706.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="781" y1="555.5" x2="781" y2="694.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="860" y1="617.5" x2="860" y2="694.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="860" y1="792.5" x2="860" y2="855.5" stroke="#777575" strokeWidth="55" strokeLinecap="round"/>
    <line x1="934" y1="666.5" x2="934" y2="745.5" stroke="#0167C6" strokeWidth="55" strokeLinecap="round"/>
    <line x1="934" y1="819.5" x2="934" y2="897.5" stroke="#777575" strokeWidth="55" strokeLinecap="round"/>
    <line x1="1007" y1="716.5" x2="1007" y2="855.5" stroke="#777575" strokeWidth="55" strokeLinecap="round"/>
    <line x1="1077" y1="750.5" x2="1077" y2="803.5" stroke="#777575" strokeWidth="47" strokeLinecap="round"/>
    </svg>
  );
}
