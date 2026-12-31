import { useEffect, useRef, useState } from 'react';
import Modal from '../common/Modal';
import Input, { Select } from '../ui/Input';
import Button from '../ui/Button';
import Alert from '../ui/Alert';

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

const emptyForm = { name: '', url: '', status: 'active' };

function validate(values) {
  const errors = {};
  const name = values.name.trim();
  const url = values.url.trim();

  if (!name) errors.name = 'Name is required.';
  else if (name.length > 100) errors.name = 'Name must not exceed 100 characters.';

  if (!url) errors.url = 'URL is required.';
  else if (url.length > 2048) errors.url = 'URL must not exceed 2048 characters.';

  if (!['active', 'inactive'].includes(values.status)) {
    errors.status = 'Status must be active or inactive.';
  }

  return errors;
}

export default function WebsiteFormModal({ isOpen, mode, initialWebsite, isSubmitting, serverFieldErrors, onClose, onSubmit }) {
  const isEdit = mode === 'edit';
  const [values, setValues] = useState(emptyForm);
  const [touched, setTouched] = useState({});
  const [localErrors, setLocalErrors] = useState({});
  const [editedState, setEditedState] = useState({ errorsRef: null, fields: {} });
  const initStateRef = useRef({ isOpen: false, websiteId: null, mode: 'create' });

  useEffect(() => {
    const websiteId = isEdit ? initialWebsite?.id ?? null : null;
    const prev = initStateRef.current;

    // Seed form values when the dialog opens (or switches target), not on every
    // object identity change from a background detail refresh while typing.
    if (isOpen && (!prev.isOpen || prev.websiteId !== websiteId || prev.mode !== mode)) {
      setValues(
        isEdit && initialWebsite
          ? {
              name: initialWebsite.name || '',
              url: initialWebsite.url || '',
              status: initialWebsite.status || 'active',
            }
          : emptyForm
      );
      setTouched({});
      setLocalErrors({});
    }

    initStateRef.current = { isOpen, websiteId, mode };
  }, [isOpen, isEdit, initialWebsite, mode]);

  const editedFields =
    isOpen && editedState.errorsRef === serverFieldErrors ? editedState.fields : {};

  const activeServerErrors = {};
  for (const [field, message] of Object.entries(serverFieldErrors || {})) {
    if (!editedFields[field]) activeServerErrors[field] = message;
  }
  const mergedErrors = { ...localErrors, ...activeServerErrors };

  const handleClose = () => {
    if (isSubmitting) return;
    setEditedState({ errorsRef: null, fields: {} });
    onClose();
  };

  const handleChange = (event) => {
    const { name, value } = event.target;
    setValues((prev) => ({ ...prev, [name]: value }));
    setEditedState((prev) => {
      const base = prev.errorsRef === serverFieldErrors ? prev.fields : {};
      if (base[name]) return prev;
      return { errorsRef: serverFieldErrors, fields: { ...base, [name]: true } };
    });
    if (touched[name]) {
      setLocalErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
  };

  const handleBlur = (event) => {
    const { name } = event.target;
    setTouched((prev) => ({ ...prev, [name]: true }));
    setLocalErrors(validate(values));
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    const errors = validate(values);
    setLocalErrors(errors);
    setTouched({ name: true, url: true, status: true });
    if (Object.keys(errors).length > 0) return;

    onSubmit({
      name: values.name.trim(),
      url: values.url.trim(),
      status: values.status,
    });
  };

  return (
    <Modal
      title={isEdit ? 'Edit website' : 'Add website'}
      description={
        isEdit
          ? 'Update the website details. Changing the URL resets verification to pending.'
          : 'Add a website to your FlowPilot workspace.'
      }
      isOpen={isOpen}
      onClose={isSubmitting ? () => {} : handleClose}
      maxWidth="max-w-lg"
    >
      <form className="space-y-4" onSubmit={handleSubmit} noValidate>
        <Input
          id="website-name"
          name="name"
          label="Website name"
          required
          maxLength={100}
          value={values.name}
          onChange={handleChange}
          onBlur={handleBlur}
          disabled={isSubmitting}
          placeholder="e.g. Company website"
          error={mergedErrors.name}
        />

        <Input
          id="website-url"
          name="url"
          label="Website URL"
          type="text"
          required
          maxLength={2048}
          value={values.url}
          onChange={handleChange}
          onBlur={handleBlur}
          disabled={isSubmitting}
          placeholder="https://example.com"
          error={mergedErrors.url}
          hint="Use a public http or https URL."
        />

        <Select
          id="website-status"
          name="status"
          label="Status"
          value={values.status}
          onChange={handleChange}
          disabled={isSubmitting}
          error={mergedErrors.status}
        >
          {STATUS_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>

        {isEdit && initialWebsite?.normalizedUrl && initialWebsite.normalizedUrl !== initialWebsite.url ? (
          <Alert tone="info">
            <span className="font-medium text-gray-700">Normalized URL:</span>{' '}
            <span className="break-all">{initialWebsite.normalizedUrl}</span>
          </Alert>
        ) : null}

        <div className="flex flex-col-reverse gap-2 border-t border-gray-200 pt-5 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={handleClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" loading={isSubmitting}>
            {isSubmitting ? (isEdit ? 'Saving...' : 'Adding...') : isEdit ? 'Save changes' : 'Add website'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
