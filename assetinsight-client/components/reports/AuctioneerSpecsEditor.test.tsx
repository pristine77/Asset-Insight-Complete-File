import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import AuctioneerSpecsEditor from "./AuctioneerSpecsEditor";
import { applyPreviewSpecEdit } from "@/lib/previewSpecEdits";

const baseProps = {
  lot: {
    title: "Mack Dump Truck",
    categories: "Trucks",
    specifications: [],
  },
  lotIndex: 0,
  specsByCategory: new Map(),
  onChange: vi.fn(),
  onDelete: vi.fn(),
  includeDamageAnalysis: true,
  damageAnalysis: "",
  onDamageAnalysisChange: vi.fn(),
};

describe("AuctioneerSpecsEditor Damage Analysis policy", () => {
  it("renders the Damages editor for an eligible lot", () => {
    render(<AuctioneerSpecsEditor {...baseProps} damageEligible />);

    expect(screen.getByText("Damages")).toBeInTheDocument();
    expect(screen.queryByText("Damage Analysis not required")).not.toBeInTheDocument();
  });

  it("renders the corrected exclusion notice for a lot above 1000", () => {
    render(<AuctioneerSpecsEditor {...baseProps} damageEligible={false} />);

    expect(screen.getByText("Damage Analysis not required")).toBeInTheDocument();
    expect(
      screen.getByText(
        "This lot is above 1000, so Damage Analysis is excluded from the report and generated files."
      )
    ).toBeInTheDocument();
  });
});

describe('reviewed spec authority', () => {
  const category = { parentCategory: 'Assets', childCategory: 'Equipment', fields: ['Overall Length', 'Overall Width', 'Overall Height'] };
  const categories = new Map([['equipment', category]]);

  it.each(['Scratches visible on left side', 'Serial label is not visible under the panel', 'Visible wear and damage'])('preserves narrative text on opening and saving: %s', value => {
    const changed = vi.fn();
    render(<AuctioneerSpecsEditor {...baseProps} lot={{ condition_report_specs_reviewed: true, condition_report_specs: { Notes: value } }} onChange={changed} />);
    fireEvent.click(screen.getByRole('button', { name: value }));
    expect(screen.getByPlaceholderText('Edit the full field value')).toHaveValue(value);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(changed).toHaveBeenCalledWith(0, 'Notes', value);
  });

  it('keeps explicit blanks and meaningful missing labels editable after review', () => {
    render(<AuctioneerSpecsEditor {...baseProps} lot={{ categories: 'Equipment', condition_report_specs_reviewed: true,
      condition_report_specs: { 'Overall Length': '', Notes: 'N/A' } }} specsByCategory={categories} />);
    expect(screen.getByRole('button', { name: 'Remove Overall Length' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'N/A' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Overall Width' })).not.toBeInTheDocument();
  });

  it('does not recreate cleared rows after reopen or category changes', () => {
    const lot = { categories: 'Equipment', condition_report_specs_reviewed: true, condition_report_specs: {} };
    const { rerender } = render(<AuctioneerSpecsEditor {...baseProps} lot={lot} specsByCategory={categories} />);
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    rerender(<AuctioneerSpecsEditor {...baseProps} lot={{ ...lot, categories: 'Other' }} specsByCategory={new Map([['other', { ...category, fields: ['Weight', 'Fuel'] }]])} />);
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Add field' })).toBeInTheDocument();
  });

  it('deletes every spec and explicitly re-adds a field without restoring stale values', () => {
    function Editor() {
      const [lot, setLot] = useState<any>({ categories: 'Equipment', condition_report_specs_reviewed: true,
        condition_report_specs: { Length: '10 ft' }, condition_report_specs_manual_overrides: { Length: 'old length' } });
      return <><AuctioneerSpecsEditor {...baseProps} lot={lot} specsByCategory={categories}
        onChange={(_, field, value) => setLot((current: any) => applyPreviewSpecEdit(current, field, value, category.fields))}
        onDelete={(_, field) => setLot((current: any) => applyPreviewSpecEdit(current, field, '', category.fields, { deleted: true }))}
        onAdd={(_, field, value) => setLot((current: any) => applyPreviewSpecEdit(current, field, value, category.fields, { added: true }))} />
        <output data-testid="reviewed-lot">{JSON.stringify(lot)}</output></>;
    }
    render(<Editor />);
    expect(screen.queryByRole('button', { name: 'Remove Length' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Overall Length' }));
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('reviewed-lot').textContent!).condition_report_specs).toEqual({});
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    fireEvent.change(screen.getByPlaceholderText('Example: Engine Hours'), { target: { value: 'Length' } });
    fireEvent.change(screen.getByPlaceholderText('Edit the full field value'), { target: { value: '14 ft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: '14 ft' })).toBeInTheDocument();
    const edited = JSON.parse(screen.getByTestId('reviewed-lot').textContent!);
    expect(edited.condition_report_specs_manual_overrides).toEqual({ Length: '14 ft' });
    expect(edited.condition_report_specs_deleted).toEqual([]);
  });

  it('offers the category fields a saved lot no longer shows, to pick instead of type (826110, 2026-12-15)', () => {
    const onAdd = vi.fn();
    render(<AuctioneerSpecsEditor {...baseProps} lot={{ categories: 'Equipment', condition_report_specs_reviewed: true,
      condition_report_specs: { 'Overall Length': '12 ft' } }} specsByCategory={categories} onAdd={onAdd} />);
    // Overall Width and Height plus the four always-offered fields (Serial Number, Has Key, ...).
    expect(screen.getByText('6 more Equipment fields can be added')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    expect(screen.getByText('Pick one of the Equipment fields not on this lot (6), or type a new name above.')).toBeInTheDocument();
    const offered = screen.getByRole('group', { name: 'Fields not on this lot' });
    expect(offered).toHaveTextContent('Overall Width');
    expect(offered).toHaveTextContent('Overall Height');
    expect(offered).not.toHaveTextContent('Overall Length');
    fireEvent.change(screen.getByLabelText('Field name'), { target: { value: 'hei' } });
    expect(screen.getByRole('group', { name: 'Fields not on this lot' }).textContent).toBe('Overall Height');
    fireEvent.change(screen.getByLabelText('Field name'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Overall Width' }));
    expect(screen.getByLabelText('Field name')).toHaveValue('Overall Width');
    expect(screen.getByLabelText('Field value')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Overall Width' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('Field value'), { target: { value: '9 ft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onAdd).toHaveBeenCalledWith(0, 'Overall Width', '9 ft');
  });

  it.each(['Length', 'Overall Length (ft)'])('protects existing values when a custom name is an alias (%s)', name => {
    const onAdd = vi.fn();
    render(<AuctioneerSpecsEditor {...baseProps} lot={{ categories: 'Equipment', condition_report_specs_reviewed: true,
      condition_report_specs: { 'Overall Length': '12 ft' } }} specsByCategory={categories} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    fireEvent.change(screen.getByLabelText('Field name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Field value'), { target: { value: '9 ft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText('This field already exists. Edit the existing value.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Edit the full field value')).toHaveValue('12 ft');
  });

  it('keeps the current category and allows a new name when the filter finds no matches', () => {
    const onAdd = vi.fn();
    const specs = new Map(categories);
    specs.set('trucks', { ...category, childCategory: 'Trucks', fields: ['Axle Count'] });
    render(<AuctioneerSpecsEditor {...baseProps} lotIndex={3} lot={{ categories: 'Trucks', condition_report_specs_reviewed: true }}
      specsByCategory={specs} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    expect(screen.queryByRole('button', { name: 'Overall Width' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Axle Count' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Field name'), { target: { value: 'Inspector notes' } });
    expect(screen.queryByRole('group', { name: 'Fields not on this lot' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Field value'), { target: { value: 'No damage observed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onAdd).toHaveBeenCalledWith(3, 'Inspector notes', 'No damage observed');
  });

  it('offers nothing extra while every category field is still shown', () => {
    render(<AuctioneerSpecsEditor {...baseProps} lot={{ categories: 'Equipment', condition_report_specs: { 'Overall Length': '12 ft' } }} specsByCategory={categories} />);
    expect(screen.queryByText(/can be added$/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    expect(screen.queryByRole('group', { name: 'Fields not on this lot' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Pick one of the/)).not.toBeInTheDocument();
  });

  it('keeps explicitly distinct registry dimension fields and working dimensions separate', () => {
    render(<AuctioneerSpecsEditor {...baseProps} lot={{ categories: 'Equipment', condition_report_specs_reviewed: true,
      condition_report_specs: { Length: '10 ft', 'Overall Length': '12 ft', 'Working Width': '8 ft' } }}
      specsByCategory={new Map([['equipment', { ...category, fields: ['Length', 'Overall Length', 'Working Width'] }]])} />);
    for (const field of ['Length', 'Overall Length', 'Working Width']) expect(screen.getByRole('button', { name: `Remove ${field}` })).toBeInTheDocument();
  });
});
