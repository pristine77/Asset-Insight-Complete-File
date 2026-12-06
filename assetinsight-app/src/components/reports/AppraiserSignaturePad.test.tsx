import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PanResponder, type GestureResponderEvent, type PanResponderCallbacks, type PanResponderGestureState } from 'react-native';
import AppraiserSignaturePad from './AppraiserSignaturePad';

const mockDrawPath = jest.fn();

jest.mock('@shopify/react-native-skia', () => ({
  Canvas: require('react-native').View,
  Path: () => null,
  ImageFormat: { PNG: 0 },
  PaintStyle: { Stroke: 1 },
  StrokeCap: { Round: 1 },
  StrokeJoin: { Round: 1 },
  Skia: {
    Color: (color: string) => color,
    Path: { Make: () => ({ moveTo: jest.fn(), lineTo: jest.fn(), dispose: jest.fn() }) },
    Paint: () => ({
      setAntiAlias: jest.fn(), setColor: jest.fn(), setStyle: jest.fn(), setStrokeWidth: jest.fn(),
      setStrokeCap: jest.fn(), setStrokeJoin: jest.fn(), dispose: jest.fn(),
    }),
    Surface: {
      MakeOffscreen: () => ({
        getCanvas: () => ({ clear: jest.fn(), drawPath: mockDrawPath }),
        flush: jest.fn(),
        makeImageSnapshot: () => ({ encodeToBase64: () => `image-${mockDrawPath.mock.calls.length}`, dispose: jest.fn() }),
        dispose: jest.fn(),
      }),
    },
  },
}));

let handlers: PanResponderCallbacks;

beforeEach(() => {
  mockDrawPath.mockClear();
  jest.spyOn(PanResponder, 'create').mockImplementation((callbacks) => {
    handlers = callbacks;
    return { panHandlers: {}, getInteractionHandle: () => null };
  });
});

afterEach(() => jest.restoreAllMocks());

async function drawStroke(x: number) {
  const point = { nativeEvent: { locationX: x, locationY: x } } as GestureResponderEvent;
  const gesture = {} as PanResponderGestureState;
  await act(() => {
    handlers.onPanResponderGrant?.(point, gesture);
    handlers.onPanResponderRelease?.(point, gesture);
  });
}

it('saves all strokes after the parent receives each signature and clears before drawing again', async () => {
  const saveSignature = jest.fn();
  function ControlledPad() {
    const [value, setValue] = useState('');
    return <AppraiserSignaturePad value={value} themeColor="#333" onChange={(next) => {
      saveSignature(next);
      setValue(next || '');
    }} />;
  }

  await render(<ControlledPad />);
  await fireEvent(screen.getByTestId('appraiser-signature-area'), 'layout', { nativeEvent: { layout: { width: 200, height: 100 } } });
  await drawStroke(20);
  expect(saveSignature).toHaveBeenLastCalledWith('data:image/png;base64,image-1');
  await drawStroke(35);
  expect(saveSignature).toHaveBeenLastCalledWith('data:image/png;base64,image-3');

  await fireEvent.press(screen.getByText('Clear'));
  expect(saveSignature).toHaveBeenLastCalledWith(null);
  await drawStroke(60);
  expect(saveSignature).toHaveBeenLastCalledWith('data:image/png;base64,image-4');
});
