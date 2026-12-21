import { useState, type ReactElement, type ReactNode } from "react";
import {
  Button,
  Checkbox,
  FieldError,
  Form,
  Heading,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Radio,
  RadioGroup,
  Select,
  SelectValue,
  Switch,
  Text,
  TextArea,
  TextField,
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
  useRenderContext,
} from "@synthryn/sytui";
import { pageWidth, type AppPageProps } from "./app-page.ts";
import { ROLE } from "./page.tsx";
import { ICON } from "./icons.ts";
import { THEME_IDS, THEME_INFO } from "./theme.ts";

const PROSE = "whitespace-normal text-muted-foreground";

interface Note {
  title: string;
  description: string;
}

/** One titled card of the settings page: the title and what it covers beside the controls once the page is wide. */
function Card(props: {
  title: string;
  description: string;
  wide: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <section
      aria-label={props.title}
      className={`flex ${props.wide ? "flex-row gap-4" : "flex-col gap-[16px]"} bg-background rounded-xl border border-border px-4 py-[16px]`}
    >
      <div className={`flex flex-col ${props.wide ? "w-[26ch] shrink-0" : ""}`}>
        <Heading level={2} className="text-foreground font-bold">
          {props.title}
        </Heading>
        <span className={PROSE}>{props.description}</span>
      </div>
      <div className="flex flex-col gap-[16px] flex-1 min-w-0">{props.children}</div>
    </section>
  );
}

function textField(props: {
  name: string;
  label: string;
  hint: string;
  required?: boolean;
  placeholder?: string;
  defaultValue?: string;
  validate?: (value: string) => string | null;
}): ReactElement {
  return (
    <TextField
      name={props.name}
      isRequired={props.required ?? false}
      defaultValue={props.defaultValue ?? ""}
      {...(props.validate === undefined ? {} : { validate: props.validate })}
      className="flex flex-col flex-1 min-w-[24ch]"
    >
      <Label className="text-foreground font-bold">{props.label}</Label>
      <Input {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })} />
      <Text slot="description" className={PROSE}>
        {props.hint}
      </Text>
      <FieldError className="text-destructive" />
    </TextField>
  );
}

/** Label on the left, control on the right: the whole row is the press target of the control. */
const SETTING =
  "flex flex-row-reverse justify-between gap-3 text-foreground data-[focus-visible]:underline";

/** A setting: its control row, then what it does. */
function settingRow(description: string, control: ReactElement): ReactElement {
  return (
    <div key={description} className="flex flex-col">
      {control}
      <span className={PROSE}>{description}</span>
    </div>
  );
}

const email = (value: string): string | null =>
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(value) ? null : "Enter an email address like ada@example.com";

const url = (value: string): string | null =>
  value === "" || /^https?:\/\/\S+$/u.test(value)
    ? null
    : "Start the address with http:// or https://";

const VISIBILITY = [
  { id: "public", label: "Anyone" },
  { id: "team", label: "My team" },
  { id: "private", label: "Only me" },
] as const;
type Visibility = (typeof VISIBILITY)[number]["id"];

/** The appearance card: a Select of every theme, applied to the whole showcase. */
function ThemeCard(props: {
  mode: AppPageProps["mode"];
  setMode: AppPageProps["setMode"];
  wide: boolean;
}): ReactElement {
  return (
    <Card title="Appearance" description="The colours of this app." wide={props.wide}>
      <Select
        aria-label="Colour theme"
        selectedKey={props.mode}
        onSelectionChange={(key) => {
          const next = THEME_IDS.find((id) => id === key);
          if (next !== undefined) props.setMode(next);
        }}
        className="flex flex-col"
      >
        <Label className="text-foreground font-bold">Colour theme</Label>
        <Button>
          <SelectValue />
          <span>{ICON.chevronDown}</span>
        </Button>
        <Text slot="description" className={PROSE}>
          Applies to the whole showcase at once.
        </Text>
        <Popover>
          <ListBox aria-label="Colour themes">
            {THEME_IDS.map((id) => (
              <ListBoxItem key={id} id={id} textValue={THEME_INFO[id].name}>
                {THEME_INFO[id].name}
              </ListBoxItem>
            ))}
          </ListBox>
        </Popover>
      </Select>
    </Card>
  );
}

/** A settings page: sectioned cards of fields, a theme Select, switches and a radio group; a submit that validates, then a Toast. */
export function SettingsForm(props: AppPageProps): ReactElement {
  const [queue] = useState(() => new ToastQueue<Note>());
  const [news, setNews] = useState(true);
  const [digest, setDigest] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>("team");
  const [showEmail, setShowEmail] = useState(false);
  const [saved, setSaved] = useState("Nothing saved yet");
  const wide = pageWidth(useRenderContext().viewport.columns) >= 70;
  return (
    <div className="flex flex-col gap-[16px] w-full max-w-[112ch]">
      <Form
        aria-label="Account settings"
        className="flex flex-col gap-[16px]"
        onSubmit={(event) => {
          const summary = `${event.data.name ?? ""} <${event.data.email ?? ""}>`;
          setSaved(`Saved ${summary}`);
          queue.add({ title: "Settings saved", description: summary }, { timeout: 6000 });
        }}
        onReset={() => {
          setNews(true);
          setDigest(false);
          setVisibility("team");
          setShowEmail(false);
          setSaved("Reset to the defaults");
        }}
      >
        <Card title="Profile" description="How you appear to the people you work with." wide={wide}>
          <div className="flex flex-row flex-wrap gap-x-4 gap-y-[16px]">
            {textField({
              name: "name",
              label: "Name",
              hint: "Your full name.",
              required: true,
              defaultValue: "Ada Lovelace",
            })}
            {textField({
              name: "email",
              label: "Email",
              hint: "Used to sign in and for notifications.",
              required: true,
              placeholder: "ada@example.com",
              validate: email,
            })}
          </div>
          {textField({
            name: "site",
            label: "Website",
            hint: "Shown on your profile. Optional.",
            validate: url,
          })}
          <TextField name="bio" defaultValue="Wrote the first program." className="flex flex-col">
            <Label className="text-foreground font-bold">Bio</Label>
            <TextArea />
            <Text slot="description" className={PROSE}>
              A line or two about you.
            </Text>
          </TextField>
        </Card>
        <ThemeCard mode={props.mode} setMode={props.setMode} wide={wide} />
        <Card title="Notifications" description="Choose what reaches your inbox." wide={wide}>
          {settingRow(
            "New features and improvements, about once a month.",
            <Switch className={SETTING} isSelected={news} onChange={setNews}>
              Product news
            </Switch>,
          )}
          {settingRow(
            "A summary of team activity every Monday.",
            <Switch className={SETTING} isSelected={digest} onChange={setDigest}>
              Weekly digest
            </Switch>,
          )}
        </Card>
        <Card title="Privacy" description="Who can see your profile." wide={wide}>
          <RadioGroup
            aria-label="Profile visibility"
            value={visibility}
            onChange={(value) => {
              const next = VISIBILITY.find((option) => option.id === value);
              if (next !== undefined) setVisibility(next.id);
            }}
          >
            {VISIBILITY.map((option) => (
              <Radio key={option.id} value={option.id}>
                {option.label}
              </Radio>
            ))}
          </RadioGroup>
          <Checkbox isSelected={showEmail} onChange={setShowEmail}>
            Show my email on the profile
          </Checkbox>
        </Card>
        <div className="flex flex-row justify-end gap-2 px-3">
          <Button type="reset" variant="secondary">
            Reset
          </Button>
          <Button type="submit">Save</Button>
        </div>
      </Form>
      <span {...ROLE.status} className={`${PROSE} px-3`}>
        {`${saved}. News ${news ? "on" : "off"}, digest ${digest ? "on" : "off"}. Visible to ${VISIBILITY.find((option) => option.id === visibility)?.label.toLowerCase() ?? ""}.`}
      </span>
      <ToastRegion<Note> queue={queue}>
        {({ toast }) => (
          <Toast<Note> toast={toast}>
            <ToastContent>
              <Text slot="title">{toast.content.title}</Text>
              <Text slot="description">{toast.content.description}</Text>
            </ToastContent>
            <Button slot="close" size="sm" variant="quiet">
              x
            </Button>
          </Toast>
        )}
      </ToastRegion>
    </div>
  );
}
