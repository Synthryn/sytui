import {
  Composer,
  DocumentEditor,
  Form,
  FormField,
  Input,
  SecretInput,
  Slider,
  Switch,
} from "@sytui/react";

export const controlledChildren = (
  <Form submit={<Switch checked />}>
    <FormField label="draft">
      <Input value="draft" />
    </FormField>
  </Form>
);
export const composerAttachments = <Composer attachments={<Input readOnly value="file" />} />;
// @ts-expect-error Document editors require their native controller.
export const missingDocument = <DocumentEditor />;
// @ts-expect-error Slider value stays numeric.
export const invalidSlider = <Slider value="1" />;
// @ts-expect-error Native controller props do not accept arbitrary objects.
export const invalidController = <Input controller={{}} />;
// @ts-expect-error Plaintext secret inputs do not acquire browser callbacks.
export const invalidSecret = <SecretInput onChange={() => undefined} />;
const extra = { value: "draft", typo: true };
// @ts-expect-error Variable spreads retain exact native prop names.
export const extraInput = <Input {...extra} />;
