import Modal from './Modal';
import Button from '../ui/Button';

export default function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  isConfirming = false,
  onConfirm,
  onClose,
}) {
  return (
    <Modal
      title={title}
      description={description}
      isOpen={isOpen}
      onClose={isConfirming ? () => {} : onClose}
      maxWidth="max-w-md"
    >
      <p className="text-sm text-gray-500">This action cannot be undone.</p>
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={isConfirming}>
          {cancelLabel}
        </Button>
        <Button
          variant={tone === 'danger' ? 'danger' : 'primary'}
          onClick={onConfirm}
          loading={isConfirming}
          disabled={isConfirming}
        >
          {isConfirming ? 'Please wait...' : confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
