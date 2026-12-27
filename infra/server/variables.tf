variable "tenancy_id" {
  description = "The account: ocid1.tenancy..., on the page of your profile in the Oracle console"
  type        = string
}

variable "region" {
  description = "Your home region, such as eu-frankfurt-1. Free servers exist only there"
  type        = string
}

variable "availability_domain" {
  description = "Which data centre of the region, 1 to 3. Try another when one is out of capacity. Some regions have only 1"
  type        = number
  default     = 1
}

variable "ssh_public_key" {
  description = "File with the public half of your SSH key"
  type        = string
  default     = "~/.ssh/id_ed25519.pub"
}

variable "admin_addresses" {
  description = "Addresses that may use the bastion, such as [\"203.0.113.7/32\"]. Your own: curl https://ifconfig.me"
  type        = list(string)
  validation {
    condition     = length(var.admin_addresses) > 0 && !contains(var.admin_addresses, "0.0.0.0/0")
    error_message = "Name your own address, not the whole internet."
  }
}

variable "budget_email" {
  description = "Who hears about it when something costs money"
  type        = string
}
