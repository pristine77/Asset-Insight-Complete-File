import type { ViewStyle } from 'react-native';

/*
   How a form's text boxes look (owner 2026-12-04, Salvage and Real estate):
   "make the line around text box a little thicker" and "make the textbox
   feel a little deep". A firmer 1.5 outline and a soft shadow inside the top
   edge, so each box reads as a well to type into. The inset shadow needs the
   New Architecture (on here) and Android 10 or later; older phones just show
   the outline.
*/
export const TEXT_BOX_BORDER = '#BFC5CE';

export const textBoxDepth: ViewStyle = {
  backgroundColor: '#FCFCFD',
  borderWidth: 1.5,
  borderColor: TEXT_BOX_BORDER,
  boxShadow: 'inset 0px 2px 4px rgba(17, 24, 39, 0.10)',
};
