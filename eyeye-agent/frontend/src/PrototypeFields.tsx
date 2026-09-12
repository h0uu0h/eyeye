import { Field, Input, Select, Textarea } from "@airjelly/react";
import { useId, type ComponentProps } from "react";

export function LabeledInput(props: ComponentProps<typeof Input>) {
  const id = useId();
  return <Field htmlFor={props.id ?? id} label={props.label ?? ""}><Input {...props} id={props.id ?? id} /></Field>;
}
export function LabeledSelect(props: ComponentProps<typeof Select>) {
  const id = useId();
  return <Field htmlFor={props.id ?? id} label={props.label ?? ""}><Select {...props} id={props.id ?? id} /></Field>;
}
export function LabeledTextarea(props: ComponentProps<typeof Textarea>) {
  const id = useId();
  return <Field htmlFor={props.id ?? id} label={props.label ?? ""}><Textarea {...props} label={undefined} id={props.id ?? id} /></Field>;
}
